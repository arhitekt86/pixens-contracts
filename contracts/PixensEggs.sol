// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import "@openzeppelin/contracts/token/ERC721/extensions/ERC721Enumerable.sol";
import "@openzeppelin/contracts/token/ERC721/extensions/ERC721Burnable.sol";
import "@openzeppelin/contracts/token/common/ERC2981.sol";
import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/Strings.sol";

/**
 * @title PIXENS — Eggs (breeding output) NFT collection
 * @notice Eggs are mintable ONLY by addresses holding MINTER_ROLE
 *         (PixensBreeding contract is the canonical minter).
 *         Eggs are burnable on hatch by HATCHER_ROLE addresses.
 *
 *         Egg supply is uncapped — it scales with breeding activity
 *         and the burn-rate balances new mints. Each egg carries
 *         on-chain references to its parent Pixens + a rarityFloor
 *         (computed at breed time, locks the minimum tier of the
 *         eventual hatched Pixen).
 *
 *         Royalty: EIP-2981 — 2.5% (lower than Pixens since eggs
 *         are intermediate state and trade more frequently).
 */
contract PixensEggs is ERC721Enumerable, ERC721Burnable, ERC2981, AccessControl, ReentrancyGuard {
    using Strings for uint256;

    bytes32 public constant MINTER_ROLE  = keccak256("MINTER_ROLE");
    bytes32 public constant HATCHER_ROLE = keccak256("HATCHER_ROLE");

    /** Per-egg breeding context. Persists for the egg's lifetime
     *  (until burn-on-hatch). Off-chain UIs read this to render
     *  parent lineage + tier prediction. */
    struct EggData {
        uint256 parentA;     // Pixen tokenId
        uint256 parentB;     // Pixen tokenId
        uint8 rarityFloor;   // 0=common, 1=uncommon, 2=rare, 3=epic, 4=legendary, 5=mythic
        uint64 createdAt;    // block.timestamp at mint
    }

    mapping(uint256 => EggData) public eggData;
    uint256 public nextTokenId = 1;
    string private _baseTokenURI;

    event EggMinted(address indexed to, uint256 indexed tokenId, uint256 parentA, uint256 parentB, uint8 rarityFloor);
    event EggBurnedForHatch(address indexed owner, uint256 indexed tokenId, uint256 hatchedPixenId);
    event BaseURIUpdated(string newBaseURI);

    constructor(
        string memory baseURI_,
        address royaltyRecipient_,
        uint96 royaltyBps_
    ) ERC721("PIXENS Eggs", "PIXEGG") {
        _baseTokenURI = baseURI_;
        _setDefaultRoyalty(royaltyRecipient_, royaltyBps_);
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
    }

    // === MINT (restricted to PixensBreeding contract) ===

    function mintEgg(
        address to,
        uint256 parentA,
        uint256 parentB,
        uint8 rarityFloor
    ) external onlyRole(MINTER_ROLE) returns (uint256) {
        require(rarityFloor <= 5, "Invalid rarity floor");
        uint256 tokenId = nextTokenId;
        unchecked { nextTokenId++; }

        eggData[tokenId] = EggData({
            parentA: parentA,
            parentB: parentB,
            rarityFloor: rarityFloor,
            createdAt: uint64(block.timestamp)
        });

        _safeMint(to, tokenId);
        emit EggMinted(to, tokenId, parentA, parentB, rarityFloor);
        return tokenId;
    }

    // === BURN ON HATCH (restricted to PixensHatchery / PixensBreeding) ===
    /** Burns the egg + emits link to the new Pixen tokenId. The actual
     *  Pixen mint happens in the calling contract (PixensBreeding via
     *  HATCHER_ROLE), which calls this AFTER the new Pixen is minted
     *  so the event chain is clean. */
    function burnForHatch(uint256 tokenId, uint256 hatchedPixenId)
        external onlyRole(HATCHER_ROLE) nonReentrant
    {
        address eggOwner = ownerOf(tokenId);
        _burn(tokenId);
        delete eggData[tokenId];
        emit EggBurnedForHatch(eggOwner, tokenId, hatchedPixenId);
    }

    // === METADATA ===

    function _baseURI() internal view override returns (string memory) {
        return _baseTokenURI;
    }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        return string(abi.encodePacked(_baseTokenURI, tokenId.toString()));
    }

    // === ADMIN ===

    function setBaseURI(string calldata newBaseURI) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _baseTokenURI = newBaseURI;
        emit BaseURIUpdated(newBaseURI);
    }

    function setRoyalty(address recipient, uint96 bps) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setDefaultRoyalty(recipient, bps);
    }

    // === ERC-165: declare combined interface support ===
    // ERC721Burnable doesn't override supportsInterface, but ERC721 does
    // (transitively from ERC165). Diamond inheritance forces us to list
    // every direct/indirect parent that defines this function.
    function supportsInterface(bytes4 interfaceId)
        public view
        override(ERC721, ERC721Enumerable, ERC2981, AccessControl)
        returns (bool)
    {
        return super.supportsInterface(interfaceId);
    }

    // === Override required by Solidity (ERC721Enumerable + ERC721Burnable) ===
    function _update(address to, uint256 tokenId, address auth)
        internal override(ERC721, ERC721Enumerable) returns (address)
    {
        return super._update(to, tokenId, auth);
    }

    function _increaseBalance(address account, uint128 amount)
        internal override(ERC721, ERC721Enumerable)
    {
        super._increaseBalance(account, amount);
    }
}
