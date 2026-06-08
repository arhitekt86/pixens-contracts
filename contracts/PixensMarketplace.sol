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
 * @title PIXENS — Marketplace (fixed-price listings)
 * @notice Lists Pixens / Pets / Eggs at a fixed BNB price. Buyers pay
 *         the listed price; contract distributes:
 *           - EIP-2981 royalty to creator (queried from source NFT)
 *           - Platform fee (2%) → feeRecipient (ops wallet)
 *           - Remainder to seller
 *
 *         Listings require ERC-721 approve(MARKETPLACE) before the
 *         seller calls `list()`. Cancellation is only allowed by the
 *         seller (or admin in emergency).
 *
 *         Architecture choice: ONE marketplace contract serving 3
 *         collections (vs 3 separate marketplaces) — simpler liquidity,
 *         shared fee structure, single approval per collection.
 *
 * Trust model:
 *   - All transfers via standard ERC-721 transferFrom (escrow-less)
 *   - Listing valid only while seller still owns + has approved
 *   - Buy() re-checks ownership + approval at execution time
 *   - Replay-safe (each listing has unique id)
 */
contract PixensMarketplace is Ownable2Step, ReentrancyGuard, Pausable {
    /** A listing — keyed by its sequential `id`. */
    struct Listing {
        address seller;          // current seller (also current NFT owner at list time)
        address nftContract;     // PixensGenesis / PixensPets / PixensEggs
        uint256 tokenId;         // NFT being sold
        uint256 priceWei;        // sale price in BNB wei
        uint64 listedAt;         // timestamp of listing
        bool active;             // false after sold/cancelled
    }

    mapping(uint256 => Listing) public listings;
    uint256 public nextListingId = 1;

    /** Approved NFT contracts. Only these can be listed. */
    mapping(address => bool) public allowedCollection;

    /** Platform fee in basis points (100 = 1%). 200 = 2% default.
     *  Sent to `feeRecipient` — typically the OPS multi-sig (separate
     *  from the CREATOR multi-sig that receives EIP-2981 royalties +
     *  primary mint revenue). Two-wallet split documented in CLAUDE.md. */
    uint96 public platformFeeBps = 200; // 2%
    address public feeRecipient;

    /** R35 audit MEDIUM: pull-payment refund pattern. When seller's
     *  receive() reverts, credit the seller here so buy() doesn't brick
     *  the buyer (NFT was already transferred). Same pattern as
     *  PixensAuctions for buyer/seller payout failures. */
    mapping(address => uint256) public refundCredits;

    event ListingCreated(uint256 indexed listingId, address indexed seller, address indexed nftContract, uint256 tokenId, uint256 priceWei);
    event ListingCancelled(uint256 indexed listingId, address indexed by);
    event ListingPriceUpdated(uint256 indexed listingId, uint256 oldPrice, uint256 newPrice);
    event ListingSold(uint256 indexed listingId, address indexed buyer, address indexed seller, uint256 priceWei, uint256 royaltyAmount, uint256 feeAmount);
    event CollectionAllowed(address indexed nftContract, bool allowed);
    event PlatformFeeUpdated(uint96 newBps, address newRecipient);
    event RefundCredited(address indexed user, uint256 amount);
    event RefundClaimed(address indexed user, uint256 amount);

    constructor(address feeRecipient_) Ownable(msg.sender) {
        require(feeRecipient_ != address(0), "Zero fee recipient");
        feeRecipient = feeRecipient_;
    }

    // === LIST ===
    /**
     * Seller lists their NFT. Must have first called approve(this,
     * tokenId) on the NFT contract OR setApprovalForAll(this, true).
     */
    function list(
        address nftContract,
        uint256 tokenId,
        uint256 priceWei
    ) external nonReentrant whenNotPaused returns (uint256 listingId) {
        require(allowedCollection[nftContract], "Collection not allowed");
        require(priceWei > 0, "Zero price");

        IERC721 nft = IERC721(nftContract);
        require(nft.ownerOf(tokenId) == msg.sender, "Not owner");
        require(
            nft.getApproved(tokenId) == address(this) || nft.isApprovedForAll(msg.sender, address(this)),
            "Marketplace not approved"
        );

        listingId = nextListingId++;
        listings[listingId] = Listing({
            seller: msg.sender,
            nftContract: nftContract,
            tokenId: tokenId,
            priceWei: priceWei,
            listedAt: uint64(block.timestamp),
            active: true
        });
        emit ListingCreated(listingId, msg.sender, nftContract, tokenId, priceWei);
    }

    // === CANCEL ===
    function cancel(uint256 listingId) external nonReentrant {
        Listing storage l = listings[listingId];
        require(l.active, "Not active");
        require(l.seller == msg.sender || msg.sender == owner(), "Not seller");
        l.active = false;
        emit ListingCancelled(listingId, msg.sender);
    }

    /** R35 audit HIGH: in-place price update. Old design forced seller
     *  to cancel + relist to change price, opening an MEV window where
     *  a bot could buy at the stale low price during the cancel→relist
     *  gap. updatePrice mutates priceWei atomically — no MEV gap. */
    function updatePrice(uint256 listingId, uint256 newPriceWei) external nonReentrant whenNotPaused {
        Listing storage l = listings[listingId];
        require(l.active, "Not active");
        require(l.seller == msg.sender, "Not seller");
        require(newPriceWei > 0, "Zero price");
        emit ListingPriceUpdated(listingId, l.priceWei, newPriceWei);
        l.priceWei = newPriceWei;
    }

    // === BUY ===
    /**
     * Pay the listing price in BNB; contract pulls the NFT from
     * the seller (via approval) + transfers to buyer. Distributes:
     *   1. Royalty (EIP-2981) → creator
     *   2. Platform fee → feeRecipient (ops wallet)
     *   3. Remainder → seller
     */
    function buy(uint256 listingId) external payable nonReentrant whenNotPaused {
        Listing storage l = listings[listingId];
        require(l.active, "Not active");
        require(msg.value >= l.priceWei, "Insufficient BNB");
        require(l.seller != msg.sender, "Cannot buy own listing");

        // Snapshot + deactivate FIRST (CEI pattern — checks-effects-interactions)
        address seller = l.seller;
        address nftContract = l.nftContract;
        uint256 tokenId = l.tokenId;
        uint256 price = l.priceWei;
        l.active = false;

        // Re-validate at execution: seller must still own + still have approved
        IERC721 nft = IERC721(nftContract);
        require(nft.ownerOf(tokenId) == seller, "Seller no longer owns");
        require(
            nft.getApproved(tokenId) == address(this) || nft.isApprovedForAll(seller, address(this)),
            "Approval revoked"
        );

        // Compute royalty (EIP-2981) — only if the NFT contract supports it
        uint256 royaltyAmount = 0;
        address royaltyRecipient = address(0);
        if (IERC165(nftContract).supportsInterface(type(IERC2981).interfaceId)) {
            (royaltyRecipient, royaltyAmount) = IERC2981(nftContract).royaltyInfo(tokenId, price);
            // Cap at 10% so a malicious NFT can't drain the seller
            if (royaltyAmount > price / 10) royaltyAmount = price / 10;
        }

        // Compute platform fee
        uint256 feeAmount = (price * platformFeeBps) / 10_000;

        // Sanity — these can't add up to more than the price
        uint256 sellerProceeds = price - royaltyAmount - feeAmount;
        require(sellerProceeds <= price, "Math underflow");

        // Transfer NFT FIRST (so the buyer is guaranteed the asset
        // even if downstream payouts fail — they're the protected party)
        nft.safeTransferFrom(seller, msg.sender, tokenId);

        // Pay royalty
        if (royaltyAmount > 0 && royaltyRecipient != address(0)) {
            (bool okR, ) = royaltyRecipient.call{value: royaltyAmount}("");
            // If royalty fails, fold it into seller proceeds rather than revert
            if (!okR) {
                sellerProceeds += royaltyAmount;
                royaltyAmount = 0;
            }
        }

        // Pay platform fee
        if (feeAmount > 0) {
            (bool okF, ) = feeRecipient.call{value: feeAmount}("");
            if (!okF) {
                sellerProceeds += feeAmount;
                feeAmount = 0;
            }
        }

        // R35 audit MEDIUM: seller payout pull-payment fallback. If seller
        // is a contract with reverting receive(), credit refund pool
        // instead of bricking the buy (NFT was already transferred to
        // buyer at line 157 — they're the protected party).
        (bool okS, ) = seller.call{value: sellerProceeds}("");
        if (!okS) {
            refundCredits[seller] += sellerProceeds;
            emit RefundCredited(seller, sellerProceeds);
        }

        // R35 audit MEDIUM: overpayment refund pull-payment fallback.
        // Buyer overpaid then can't receive — credit so they can claim
        // via withdrawRefund() instead of bricking the entire buy.
        if (msg.value > price) {
            uint256 over = msg.value - price;
            (bool okRf, ) = msg.sender.call{value: over}("");
            if (!okRf) {
                refundCredits[msg.sender] += over;
                emit RefundCredited(msg.sender, over);
            }
        }

        emit ListingSold(listingId, msg.sender, seller, price, royaltyAmount, feeAmount);
    }

    /** Pull-payment refund — claim a stuck seller payout / overpayment
     *  refund. R35 audit MEDIUM fix. */
    function withdrawRefund() external nonReentrant {
        uint256 amount = refundCredits[msg.sender];
        require(amount > 0, "Nothing to claim");
        refundCredits[msg.sender] = 0;
        (bool ok, ) = msg.sender.call{value: amount}("");
        require(ok, "BNB transfer failed");
        emit RefundClaimed(msg.sender, amount);
    }

    // === ADMIN ===

    function setCollectionAllowed(address nftContract, bool allowed) external onlyOwner {
        allowedCollection[nftContract] = allowed;
        emit CollectionAllowed(nftContract, allowed);
    }

    function setPlatformFee(uint96 newBps, address newRecipient) external onlyOwner {
        require(newBps <= 1000, "Fee too high"); // hard cap 10%
        require(newRecipient != address(0), "Zero recipient");
        platformFeeBps = newBps;
        feeRecipient = newRecipient;
        emit PlatformFeeUpdated(newBps, newRecipient);
    }

    // === EMERGENCY STOP (audit recommendation) ===
    /** Pause new listings + buys. Existing active listings stay queryable
     *  but cannot be bought while paused. Cancel still works (seller can
     *  always exit). Owner-only. */
    function pause() external onlyOwner { _pause(); }
    function unpause() external onlyOwner { _unpause(); }
}
