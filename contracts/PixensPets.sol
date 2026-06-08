// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import "@openzeppelin/contracts/token/ERC721/extensions/ERC721Enumerable.sol";
import "@openzeppelin/contracts/token/common/ERC2981.sol";
import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/access/Ownable2Step.sol";
import "@openzeppelin/contracts/utils/Strings.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title PIXENS — Pets companion NFT collection
 * @notice 30,000 pet companions for the PIXENS arcade.
 * @dev    Flat-priced mint (no tier brackets). Each pet equips on a
 *         per-game basis and applies a passive gameplay buff. Rarity
 *         is computed deterministically from tokenId off-chain (see
 *         frontend `nft/pets.ts`) so this contract stays light.
 *
 *         Same EIP-2981 royalty (2.5%) + baseURI pattern as Pixens.
 */
contract PixensPets is ERC721Enumerable, ERC2981, Ownable2Step, ReentrancyGuard {
    using Strings for uint256;

    uint256 public constant MAX_SUPPLY = 30_000;
    uint256 public constant MAX_PER_TX = 25;

    // R35 mainnet pricing — Pet 0.01 BNB (5× cheaper than Pixen 0.05).
    // Owner can tune via setMintPrice() if dynamics demand.
    uint256 public mintPrice = 0.01 ether;

    string private _baseTokenURI;

    uint256 public nextTokenId = 1;

    event PetMinted(address indexed to, uint256 indexed tokenId, uint256 pricePaid);
    event MintPriceUpdated(uint256 newPrice);
    event BaseURIUpdated(string newBaseURI);
    event WithdrawFunds(address indexed to, uint256 amount);

    constructor(
        string memory baseURI_,
        address royaltyRecipient_,
        uint96 royaltyBasisPoints_
    ) ERC721("PIXENS Pets", "PIXPET") Ownable(msg.sender) {
        _baseTokenURI = baseURI_;
        _setDefaultRoyalty(royaltyRecipient_, royaltyBasisPoints_);
    }

    function mint(uint256 quantity) external payable nonReentrant {
        require(quantity > 0 && quantity <= MAX_PER_TX, "Invalid quantity");
        require(nextTokenId + quantity - 1 <= MAX_SUPPLY, "Exceeds supply cap");

        uint256 totalCost = mintPrice * quantity;
        require(msg.value >= totalCost, "Insufficient BNB sent");

        for (uint256 i = 0; i < quantity; i++) {
            uint256 tokenId = nextTokenId;
            _safeMint(msg.sender, tokenId);
            emit PetMinted(msg.sender, tokenId, mintPrice);
            unchecked { nextTokenId++; }
        }

        if (msg.value > totalCost) {
            (bool ok, ) = msg.sender.call{value: msg.value - totalCost}("");
            require(ok, "Refund failed");
        }
    }

    function _baseURI() internal view override returns (string memory) {
        return _baseTokenURI;
    }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        return string(abi.encodePacked(_baseTokenURI, tokenId.toString()));
    }

    // === OWNER FUNCTIONS ===

    function setBaseURI(string calldata newBaseURI) external onlyOwner {
        _baseTokenURI = newBaseURI;
        emit BaseURIUpdated(newBaseURI);
    }

    function setMintPrice(uint256 newPrice) external onlyOwner {
        mintPrice = newPrice;
        emit MintPriceUpdated(newPrice);
    }

    function setRoyalty(address recipient, uint96 basisPoints) external onlyOwner {
        _setDefaultRoyalty(recipient, basisPoints);
    }

    function withdraw(address payable to) external onlyOwner nonReentrant {
        uint256 balance = address(this).balance;
        require(balance > 0, "Nothing to withdraw");
        (bool ok, ) = to.call{value: balance}("");
        require(ok, "Withdraw failed");
        emit WithdrawFunds(to, balance);
    }

    /** R35 audit HIGH: nonReentrant added (Gnosis Safe is a contract;
     *  _safeMint invokes onERC721Received which can reenter). */
    function ownerMint(address to, uint256 quantity) external onlyOwner nonReentrant {
        require(quantity > 0 && quantity <= MAX_PER_TX, "Invalid quantity");
        require(nextTokenId + quantity - 1 <= MAX_SUPPLY, "Exceeds supply cap");
        for (uint256 i = 0; i < quantity; i++) {
            uint256 tokenId = nextTokenId;
            _safeMint(to, tokenId);
            emit PetMinted(to, tokenId, 0);
            unchecked { nextTokenId++; }
        }
    }

    function supportsInterface(bytes4 interfaceId)
        public view override(ERC721Enumerable, ERC2981) returns (bool)
    {
        return super.supportsInterface(interfaceId);
    }
}
