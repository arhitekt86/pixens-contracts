// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import "@openzeppelin/contracts/token/ERC721/extensions/ERC721Enumerable.sol";
import "@openzeppelin/contracts/token/common/ERC2981.sol";
import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/access/Ownable2Step.sol";
import "@openzeppelin/contracts/utils/Strings.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title PIXENS — Genesis fighter NFT collection
 * @notice 15,000 deterministic NFTs for the PIXENS arcade.
 * @dev    Token ID ranges encode mint tier:
 *           1..1000     → Genesis (3× spell-charge multiplier in-game)
 *           1001..5000  → Origin  (1.1× multiplier)
 *           5001..15000 → Standard (1× multiplier)
 *
 *         Tier pricing reflects scarcity. Tier-aware metadata is
 *         served by the off-chain metadata exporter (frontend
 *         `nft/nftMetadata.ts`) — this contract just stores baseURI
 *         and concatenates the tokenId.
 *
 *         Royalty: EIP-2981 — 2.5% to recipient on secondary sales.
 *         (BSC marketplaces honor EIP-2981 — OpenSea, Element, etc.)
 */
contract PixensGenesis is ERC721Enumerable, ERC2981, Ownable2Step, ReentrancyGuard {
    using Strings for uint256;

    // === SUPPLY CAPS (matches CLAUDE.md spec) ===

    uint256 public constant MAX_SUPPLY      = 15_000;
    uint256 public constant GENESIS_LIMIT   = 1_000;   // ids 1..1000
    uint256 public constant ORIGIN_LIMIT    = 5_000;   // ids 1001..5000
    // Standard tier fills 5001..15000 — no separate constant needed.

    // R35 architecture: bred Pixens (from PixensBreeding.claimHatch) live
    // in a SEPARATE id range starting at 15001. They never overlap with
    // direct-mint range. Math ceiling = 15K parents × 7 breeds = 105K, so
    // the upper bound is set with buffer at 105K total ids.
    //
    //   1..1000     → Genesis     (direct mint)
    //   1001..5000  → Origin      (direct mint)
    //   5001..15000 → Standard    (direct mint)
    //   15001..105000 → Bred      (hatchMint only)
    //
    // R35 architecture: bred Pixen id range constants.
    uint256 public constant HATCHED_START_ID = 15_001;
    uint256 public constant MAX_HATCHED_ID   = 105_000;

    // === MINT PRICING (BNB) ===
    // Configurable post-deploy via owner functions so we can tune for
    // testnet / launch / post-launch dynamics without redeploying.

    // Round 35 — flat 0.05 BNB across all 15K Pixens at mainnet launch.
    // Tier ranges (Genesis 1-1000 / Origin 1001-5000 / Standard 5001+) still
    // gate gameplay multipliers + §5 tournament eligibility, but mint price
    // is uniform so early/late minters all pay the same. Owner can re-tier
    // pricing post-launch via setPrices() if dynamics demand it.
    uint256 public genesisPrice  = 0.05 ether;
    uint256 public originPrice   = 0.05 ether;
    uint256 public standardPrice = 0.05 ether;

    // === BATCH LIMITS ===

    /** Max tokens per single mint() call — prevents griefing the chain
     *  with massive single transactions + caps gas usage at ~25 mints. */
    uint256 public constant MAX_PER_TX = 25;

    // === BASE URI ===
    // tokenURI(id) returns `<baseURI><id>`. Off-chain JSON server (or
    // IPFS gateway with pre-pinned CIDs) serves the metadata for the
    // returned URL. See `frontend/src/nft/nftMetadata.ts` for schema.

    string private _baseTokenURI;

    // === STATE ===

    /** Next token id to mint via direct paid mint (1..15000 range only).
     *  Token id 0 is reserved/unused per OpenSea convention. */
    uint256 public nextTokenId = 1;

    /** R35 architecture: separate counter for bred Pixens. Reserved range
     *  starts at 15_001 and ends at 105_000 (105K ceiling = 15K × 7
     *  breeds upper bound). Bred Pixens never collide with direct-mint
     *  range — fixes the bug where hatchMint advanced the same counter
     *  as paid mint (consumed Genesis-tier ids). */
    uint256 public hatchedNextTokenId = HATCHED_START_ID;

    /** R35 audit HIGH: count of free owner-minted tokens in the direct-mint
     *  range (1..15000). Bounded by `ownerMintCap` so owner-key compromise
     *  can't drain Genesis tier for free. Bred-range ownerMints (if added)
     *  would track separately. */
    uint256 public ownerMintedCount;

    /** R35 audit HIGH: tunable cap on total owner-minted tokens. Default
     *  200 (~1.3% of 15K supply) — enough for promo + partnerships
     *  without enabling tier-drain. Owner can RAISE if needed for
     *  legitimate ops (post-launch airdrops). Mainnet recommendation:
     *  Gnosis Safe owner + 24h timelock on raises. */
    uint256 public ownerMintCap = 200;

    /** Authorized contract that can mint via hatchMint. Set post-deploy
     *  by owner (typically PixensBreeding). Compromise of this address
     *  is bounded — only minting authority, no other admin powers.
     *  Round 25: this separation lets the trusted-signer key live in
     *  Supabase WITHOUT having owner role on this contract. */
    address public hatcher;

    // === EVENTS ===

    event PixenMinted(address indexed to, uint256 indexed tokenId, uint256 pricePaid, string tier);
    event PriceUpdated(uint256 genesis, uint256 origin, uint256 standard);
    event BaseURIUpdated(string newBaseURI);
    event WithdrawFunds(address indexed to, uint256 amount);
    event HatcherSet(address indexed oldHatcher, address indexed newHatcher);

    // === CONSTRUCTOR ===

    constructor(
        string memory baseURI_,
        address royaltyRecipient_,
        uint96 royaltyBasisPoints_  // 250 = 2.5%
    ) ERC721("PIXENS Genesis", "PIXEN") Ownable(msg.sender) {
        _baseTokenURI = baseURI_;
        _setDefaultRoyalty(royaltyRecipient_, royaltyBasisPoints_);
    }

    // === MINT ===

    /**
     * Public mint. Caller pays `priceFor(quantity)` BNB.
     * Sequential token-id allocation; tier is derived from the
     * resulting id range, NOT chosen by the caller.
     *
     * Excess BNB sent above the required price is REFUNDED (avoids
     * users overpaying due to MetaMask's slow price-update ticker).
     */
    function mint(uint256 quantity) external payable nonReentrant {
        require(quantity > 0 && quantity <= MAX_PER_TX, "Invalid quantity");
        require(nextTokenId + quantity - 1 <= MAX_SUPPLY, "Exceeds supply cap");

        uint256 totalCost = priceFor(nextTokenId, quantity);
        require(msg.value >= totalCost, "Insufficient BNB sent");

        for (uint256 i = 0; i < quantity; i++) {
            uint256 tokenId = nextTokenId;
            _safeMint(msg.sender, tokenId);
            emit PixenMinted(msg.sender, tokenId, _priceForId(tokenId), tierForId(tokenId));
            unchecked { nextTokenId++; }
        }

        // Refund overpayment.
        if (msg.value > totalCost) {
            (bool ok, ) = msg.sender.call{value: msg.value - totalCost}("");
            require(ok, "Refund failed");
        }
    }

    /**
     * Calculate total cost for `quantity` mints starting at `fromId`.
     * Mints can span tier boundaries (e.g. minting #999..#1003 spans
     * Genesis + Origin), so we iterate per-id to sum the correct prices.
     */
    function priceFor(uint256 fromId, uint256 quantity) public view returns (uint256 total) {
        for (uint256 i = 0; i < quantity; i++) {
            total += _priceForId(fromId + i);
        }
    }

    /** Convenience for callers who just want the price of the next mint. */
    function nextMintPrice() external view returns (uint256) {
        return _priceForId(nextTokenId);
    }

    function _priceForId(uint256 tokenId) internal view returns (uint256) {
        if (tokenId <= GENESIS_LIMIT) return genesisPrice;
        if (tokenId <= ORIGIN_LIMIT)  return originPrice;
        return standardPrice;
    }

    /** Returns "genesis" / "origin" / "standard" / "bred" for a given
     *  tokenId. R35 architecture: bred Pixens (15001+) form a 4th tier
     *  with their own UI badge but are otherwise identical to Standard
     *  for gameplay purposes (1× spell-charge multiplier, no tournament
     *  high-tier eligibility). */
    function tierForId(uint256 tokenId) public pure returns (string memory) {
        require(tokenId > 0, "Zero tokenId");
        if (tokenId <= GENESIS_LIMIT) return "genesis";
        if (tokenId <= ORIGIN_LIMIT)  return "origin";
        if (tokenId <= MAX_SUPPLY)    return "standard";
        return "bred";
    }

    // === METADATA ===

    function _baseURI() internal view override returns (string memory) {
        return _baseTokenURI;
    }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        // baseURI must end with `/` — we just append the id without
        // adding a separator. This matches the OpenSea expectation that
        // tokenURI returns a fully-formed URL.
        return string(abi.encodePacked(_baseTokenURI, tokenId.toString()));
    }

    // === OWNER FUNCTIONS ===

    function setBaseURI(string calldata newBaseURI) external onlyOwner {
        _baseTokenURI = newBaseURI;
        emit BaseURIUpdated(newBaseURI);
    }

    function setPrices(
        uint256 genesisPrice_,
        uint256 originPrice_,
        uint256 standardPrice_
    ) external onlyOwner {
        genesisPrice = genesisPrice_;
        originPrice = originPrice_;
        standardPrice = standardPrice_;
        emit PriceUpdated(genesisPrice_, originPrice_, standardPrice_);
    }

    function setRoyalty(address recipient, uint96 basisPoints) external onlyOwner {
        _setDefaultRoyalty(recipient, basisPoints);
    }

    /** Withdraw accumulated BNB from mint payments. Accepts custom
     *  recipient so a multi-sig can hold proceeds without changing
     *  contract ownership. */
    function withdraw(address payable to) external onlyOwner nonReentrant {
        uint256 balance = address(this).balance;
        require(balance > 0, "Nothing to withdraw");
        (bool ok, ) = to.call{value: balance}("");
        require(ok, "Withdraw failed");
        emit WithdrawFunds(to, balance);
    }

    // === ADMIN MINT (for promo / airdrops / partnerships) ===
    /** Mint without payment — owner-only. Use sparingly; respects supply
     *  cap. R35 audit HIGH: nonReentrant added (Gnosis Safe is a contract;
     *  _safeMint invokes onERC721Received which can reenter). Plus
     *  ownerMintCap so owner-key compromise can't drain Genesis tier. */
    function ownerMint(address to, uint256 quantity) external onlyOwner nonReentrant {
        require(quantity > 0 && quantity <= MAX_PER_TX, "Invalid quantity");
        require(nextTokenId + quantity - 1 <= MAX_SUPPLY, "Exceeds supply cap");
        require(ownerMintedCount + quantity <= ownerMintCap, "Exceeds owner-mint cap");
        ownerMintedCount += quantity;
        for (uint256 i = 0; i < quantity; i++) {
            uint256 tokenId = nextTokenId;
            _safeMint(to, tokenId);
            emit PixenMinted(to, tokenId, 0, tierForId(tokenId));
            unchecked { nextTokenId++; }
        }
    }

    /** Owner raises (or lowers) the owner-mint cap. Cannot exceed
     *  MAX_SUPPLY. Mainnet operational recommendation: lower-only post-
     *  launch + multi-sig + timelock. */
    function setOwnerMintCap(uint256 newCap) external onlyOwner {
        require(newCap >= ownerMintedCount, "Below already-minted count");
        require(newCap <= MAX_SUPPLY, "Exceeds supply");
        ownerMintCap = newCap;
    }

    // === HATCHER MINT (called by PixensBreeding.claimHatch) ===
    /**
     * Single Pixen mint authorized only via the hatcher contract.
     * Round 25: this is how server-signed hatch reveals turn into
     * on-chain Pixens WITHOUT giving the trusted signer / hatcher
     * any other admin authority. The hatcher contract (set by owner
     * via setHatcher) is the only address that can call this.
     *
     * R35 architecture: bred Pixens live in a SEPARATE id range
     * (15_001..105_000) so they never consume Genesis-tier ids. The
     * MAX_HATCHED_ID ceiling = 105K, derived from 15K parents × 7
     * breeds upper bound + buffer. Once exhausted, hatchMint reverts
     * (breeding can still mint Eggs but they cannot hatch).
     */
    function hatchMint(address to) external returns (uint256 tokenId) {
        require(msg.sender == hatcher, "Not hatcher");
        require(hatcher != address(0), "Hatcher not configured");
        require(hatchedNextTokenId <= MAX_HATCHED_ID, "Exceeds hatched supply cap");
        tokenId = hatchedNextTokenId;
        _safeMint(to, tokenId);
        emit PixenMinted(to, tokenId, 0, tierForId(tokenId));
        unchecked { hatchedNextTokenId++; }
    }

    /** Owner-only. Set the contract address allowed to call hatchMint.
     *  Typically the deployed PixensBreeding contract. Pass address(0)
     *  to disable hatch minting entirely. */
    function setHatcher(address newHatcher) external onlyOwner {
        address old = hatcher;
        hatcher = newHatcher;
        emit HatcherSet(old, newHatcher);
    }

    // === EIP-165: declare ERC2981 + ERC721Enumerable support ===

    function supportsInterface(bytes4 interfaceId)
        public view override(ERC721Enumerable, ERC2981) returns (bool)
    {
        return super.supportsInterface(interfaceId);
    }
}
