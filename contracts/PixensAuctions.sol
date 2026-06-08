// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/access/Ownable2Step.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";
import "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import "@openzeppelin/contracts/interfaces/IERC2981.sol";
import "@openzeppelin/contracts/utils/introspection/IERC165.sol";

/**
 * @title PIXENS — Timed auctions
 * @notice English-style ascending-bid auctions for Pixens / Pets / Eggs.
 *         Bidders escrow BNB; previous top bid is auto-refunded on outbid.
 *         Anti-snipe: bid placed in the final 10 minutes extends the
 *         auction by 10 minutes (caps total extension at 24h to prevent
 *         malicious infinite extension).
 *
 * Settlement (anyone can call after endTime):
 *   - If reserve met: NFT → top bidder, funds → seller (minus royalty + fee)
 *   - If reserve not met: NFT stays with seller, top bidder refunded
 *   - If no bids: NFT stays with seller
 */
contract PixensAuctions is Ownable2Step, ReentrancyGuard, Pausable {
    struct Auction {
        address seller;
        address nftContract;
        uint256 tokenId;
        uint256 startPrice;       // opening bid (also the reserve)
        uint256 currentBid;       // top bid amount (== startPrice if no bids)
        address topBidder;        // current top bidder (zero if no bids)
        uint64 startTime;
        uint64 endTime;
        bool settled;
        bool cancelled;
    }

    mapping(uint256 => Auction) public auctions;
    uint256 public nextAuctionId = 1;

    /** Allowed NFT collections — same as marketplace. */
    mapping(address => bool) public allowedCollection;

    /** Min bid increment in basis points (500 = +5% over current). */
    uint96 public minIncrementBps = 500;

    /** Anti-snipe extension threshold. If bid lands within this many
     *  seconds of endTime, endTime extends by `snipeExtension`. */
    uint64 public constant SNIPE_THRESHOLD = 600;       // 10 minutes
    uint64 public constant SNIPE_EXTENSION = 600;       // 10 minutes
    uint64 public constant MAX_TOTAL_EXTENSION = 86400; // hard cap: 24h beyond original endTime

    uint96 public platformFeeBps = 200; // 2% (same as marketplace)
    address public feeRecipient;

    /** Per-auction extension counter (cap protection). */
    mapping(uint256 => uint64) public totalExtensionSeconds;

    /** Pull-payment refund credits — audit C-2 fix 2026-05-05.
     *  Old logic refunded synchronously via `.call`; if prev bidder's
     *  receive() reverted, funds locked + state corrupted. New logic
     *  accumulates credits + outbid bidder withdraws via `withdrawRefund`.
     *  Settlement-failure refunds (seller transferred away / approval
     *  revoked) also flow through here for consistency. */
    mapping(address => uint256) public refundCredits;

    event AuctionCreated(uint256 indexed auctionId, address indexed seller, address indexed nftContract, uint256 tokenId, uint256 startPrice, uint64 endTime);
    event BidPlaced(uint256 indexed auctionId, address indexed bidder, uint256 amount, uint64 newEndTime);
    event AuctionSettled(uint256 indexed auctionId, address indexed winner, uint256 finalBid);
    event AuctionRefundedSettlementFailed(uint256 indexed auctionId, address indexed bidder, uint256 amount, string reason);
    event AuctionCancelled(uint256 indexed auctionId);
    event PlatformFeeUpdated(uint96 newBps, address newRecipient);
    event CollectionAllowed(address indexed nftContract, bool allowed);
    event RefundCredited(address indexed bidder, uint256 amount);
    event RefundClaimed(address indexed bidder, uint256 amount);

    constructor(address feeRecipient_) Ownable(msg.sender) {
        require(feeRecipient_ != address(0), "Zero fee recipient");
        feeRecipient = feeRecipient_;
    }

    // === CREATE ===
    /**
     * Seller starts an auction. NFT must be approved to this contract.
     * Duration in seconds (1h..72h). Reserve == startPrice (top bid
     * must meet startPrice OR auction ends with no winner).
     */
    function create(
        address nftContract,
        uint256 tokenId,
        uint256 startPrice,
        uint64 durationSeconds
    ) external nonReentrant whenNotPaused returns (uint256 auctionId) {
        require(allowedCollection[nftContract], "Collection not allowed");
        require(startPrice > 0, "Zero start price");
        // R35 audit MEDIUM: reverted to mainnet 1h floor. Testnet QA used
        // 60s temporarily; the MEDIUM finding flagged this as a time-bomb.
        // 1h..72h prevents micro-grief auctions on BSC's ~3s block time.
        require(durationSeconds >= 3600 && durationSeconds <= 259200, "Duration 1h..72h");

        IERC721 nft = IERC721(nftContract);
        require(nft.ownerOf(tokenId) == msg.sender, "Not owner");
        require(
            nft.getApproved(tokenId) == address(this) || nft.isApprovedForAll(msg.sender, address(this)),
            "Auction not approved"
        );

        auctionId = nextAuctionId++;
        auctions[auctionId] = Auction({
            seller: msg.sender,
            nftContract: nftContract,
            tokenId: tokenId,
            startPrice: startPrice,
            currentBid: startPrice,
            topBidder: address(0),
            startTime: uint64(block.timestamp),
            endTime: uint64(block.timestamp) + durationSeconds,
            settled: false,
            cancelled: false
        });
        emit AuctionCreated(auctionId, msg.sender, nftContract, tokenId, startPrice, uint64(block.timestamp) + durationSeconds);
    }

    // === BID ===
    function bid(uint256 auctionId) external payable nonReentrant whenNotPaused {
        Auction storage a = auctions[auctionId];
        require(!a.settled && !a.cancelled, "Auction closed");
        require(block.timestamp < a.endTime, "Auction ended");
        require(msg.sender != a.seller, "Seller cannot bid");

        // Min bid: first bid must be ≥ startPrice; subsequent bids
        // must beat current by at least minIncrementBps.
        uint256 minBid;
        if (a.topBidder == address(0)) {
            minBid = a.startPrice;
        } else {
            minBid = a.currentBid + (a.currentBid * minIncrementBps) / 10_000;
        }
        require(msg.value >= minBid, "Bid too low");

        // Snapshot prev bidder for pull-payment refund credit
        address prevBidder = a.topBidder;
        uint256 prevBid = a.topBidder == address(0) ? 0 : a.currentBid;
        a.topBidder = msg.sender;
        a.currentBid = msg.value;

        // Anti-snipe: extend if within threshold
        uint64 newEndTime = a.endTime;
        if (a.endTime - block.timestamp < SNIPE_THRESHOLD) {
            uint64 extension = SNIPE_EXTENSION;
            // Cap total extension to MAX_TOTAL_EXTENSION
            if (totalExtensionSeconds[auctionId] + extension > MAX_TOTAL_EXTENSION) {
                extension = MAX_TOTAL_EXTENSION - totalExtensionSeconds[auctionId];
            }
            if (extension > 0) {
                newEndTime = a.endTime + extension;
                a.endTime = newEndTime;
                totalExtensionSeconds[auctionId] += extension;
            }
        }

        // Audit C-2 fix 2026-05-05: pull-payment refund pattern.
        // Outbid bidder accumulates refund credit; they withdraw via
        // `withdrawRefund` separately. Prevents griefing via reverting
        // receive() and stranded-funds state corruption.
        if (prevBid > 0 && prevBidder != address(0)) {
            refundCredits[prevBidder] += prevBid;
            emit RefundCredited(prevBidder, prevBid);
        }
        emit BidPlaced(auctionId, msg.sender, msg.value, newEndTime);
    }

    /** Pull-payment refund withdrawal — audit C-2 fix.
     *  Outbid bidders + settlement-failure bidders claim their refund
     *  here separately. Reverting receive() blocks ONLY the malicious
     *  bidder's own withdrawal, not subsequent auction state. */
    function withdrawRefund() external nonReentrant {
        uint256 amt = refundCredits[msg.sender];
        require(amt > 0, "No refund");
        refundCredits[msg.sender] = 0;
        (bool ok, ) = msg.sender.call{value: amt}("");
        require(ok, "Withdraw failed");
        emit RefundClaimed(msg.sender, amt);
    }

    // === CANCEL (only if no bids) ===
    function cancel(uint256 auctionId) external nonReentrant {
        Auction storage a = auctions[auctionId];
        require(a.seller == msg.sender || msg.sender == owner(), "Not seller");
        require(!a.settled && !a.cancelled, "Already closed");
        require(a.topBidder == address(0), "Bids placed");
        a.cancelled = true;
        emit AuctionCancelled(auctionId);
    }

    // === SETTLE (anyone, after endTime) ===
    /**
     * Permissionless settlement after auction ends. Top bidder gets
     * the NFT (if any bids), seller gets the funds (minus royalty +
     * fee), or NFT stays with seller if no bids / reserve unmet.
     * Reserve here = startPrice; first valid bid always meets reserve.
     */
    function settle(uint256 auctionId) external nonReentrant {
        Auction storage a = auctions[auctionId];
        require(!a.settled && !a.cancelled, "Already closed");
        require(block.timestamp >= a.endTime, "Not ended");

        a.settled = true;

        if (a.topBidder == address(0)) {
            // No bids — nothing to do, NFT stays with seller (no transfer happened)
            emit AuctionSettled(auctionId, address(0), 0);
            return;
        }

        // Re-validate seller still owns + still has approval. If either
        // fails, top bidder gets refund credit (pull-payment, audit C-2).
        IERC721 nft = IERC721(a.nftContract);
        if (nft.ownerOf(a.tokenId) != a.seller) {
            refundCredits[a.topBidder] += a.currentBid;
            emit RefundCredited(a.topBidder, a.currentBid);
            emit AuctionRefundedSettlementFailed(auctionId, a.topBidder, a.currentBid, "Seller no longer owns");
            emit AuctionSettled(auctionId, address(0), 0);
            return;
        }
        bool approved = nft.getApproved(a.tokenId) == address(this) || nft.isApprovedForAll(a.seller, address(this));
        if (!approved) {
            refundCredits[a.topBidder] += a.currentBid;
            emit RefundCredited(a.topBidder, a.currentBid);
            emit AuctionRefundedSettlementFailed(auctionId, a.topBidder, a.currentBid, "Approval revoked");
            emit AuctionSettled(auctionId, address(0), 0);
            return;
        }

        uint256 price = a.currentBid;

        // Compute royalty (EIP-2981)
        uint256 royaltyAmount = 0;
        address royaltyRecipient = address(0);
        if (IERC165(a.nftContract).supportsInterface(type(IERC2981).interfaceId)) {
            (royaltyRecipient, royaltyAmount) = IERC2981(a.nftContract).royaltyInfo(a.tokenId, price);
            if (royaltyAmount > price / 10) royaltyAmount = price / 10;
        }

        // Platform fee
        uint256 feeAmount = (price * platformFeeBps) / 10_000;
        uint256 sellerProceeds = price - royaltyAmount - feeAmount;

        // R35 audit HIGH: try/catch on NFT transfer. If topBidder is a
        // contract that doesn't implement onERC721Received, safeTransferFrom
        // reverts. Without this catch, settle() would brick the auction —
        // NFT stuck with seller, BNB stuck in contract. Now we credit the
        // bidder refund and end the auction as no-winner.
        try nft.safeTransferFrom(a.seller, a.topBidder, a.tokenId) {
            // happy path
        } catch {
            refundCredits[a.topBidder] += a.currentBid;
            emit RefundCredited(a.topBidder, a.currentBid);
            emit AuctionRefundedSettlementFailed(auctionId, a.topBidder, a.currentBid, "NFT receive failed");
            emit AuctionSettled(auctionId, address(0), 0);
            return;
        }

        // Pay royalty (fold into seller on failure)
        if (royaltyAmount > 0 && royaltyRecipient != address(0)) {
            (bool okR, ) = royaltyRecipient.call{value: royaltyAmount}("");
            if (!okR) sellerProceeds += royaltyAmount;
        }

        // Pay platform fee (fold into seller on failure)
        if (feeAmount > 0) {
            (bool okF, ) = feeRecipient.call{value: feeAmount}("");
            if (!okF) sellerProceeds += feeAmount;
        }

        // R35 audit HIGH: seller payout via pull-payment on failure. If
        // seller is a contract with reverting receive(), the old `require`
        // pattern would brick settle() — NFT was transferred, BNB stuck.
        // Now we credit the seller's refund pool so they can withdraw to
        // an alternate address via withdrawRefund().
        (bool okS, ) = a.seller.call{value: sellerProceeds}("");
        if (!okS) {
            refundCredits[a.seller] += sellerProceeds;
            emit RefundCredited(a.seller, sellerProceeds);
        }

        emit AuctionSettled(auctionId, a.topBidder, price);
    }

    // === ADMIN ===

    function setCollectionAllowed(address nftContract, bool allowed) external onlyOwner {
        allowedCollection[nftContract] = allowed;
        emit CollectionAllowed(nftContract, allowed);
    }

    function setPlatformFee(uint96 newBps, address newRecipient) external onlyOwner {
        require(newBps <= 1000, "Fee too high");
        require(newRecipient != address(0), "Zero recipient");
        platformFeeBps = newBps;
        feeRecipient = newRecipient;
        emit PlatformFeeUpdated(newBps, newRecipient);
    }

    function setMinIncrement(uint96 newBps) external onlyOwner {
        require(newBps >= 100 && newBps <= 5000, "1%..50%");
        minIncrementBps = newBps;
    }

    // === EMERGENCY STOP (audit recommendation) ===
    function pause() external onlyOwner { _pause(); }
    function unpause() external onlyOwner { _unpause(); }
}
