// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/access/Ownable2Step.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";
import "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import "./PixensEggs.sol";
import "./SignedActionLib.sol";

/** Minimal interface for PixensGenesis.hatchMint — round 25 separation
 *  pattern. PixensBreeding is set as `hatcher` on Genesis post-deploy
 *  via `genesis.setHatcher(address(this))` so claimHatch can mint a
 *  fresh Pixen WITHOUT this contract holding owner authority. */
interface IPixensHatcher {
    function hatchMint(address to) external returns (uint256 tokenId);
}

/**
 * @title PIXENS — Breeding contract
 * @notice Burns BNB + decrements parent fertility → mints an Egg.
 *         Hatching a placed egg produces a new Pixen with traits
 *         determined by the trusted server (server signs the result;
 *         this contract verifies the signature, burns the egg, and
 *         the new Pixen mint flows through the genesis contract's
 *         `ownerMint` (granted via OWNER_MINTER_ROLE).
 *
 * Trust model:
 *   - On-chain: parent ownership, breed counter, BNB cost, cooldown
 *   - Off-chain (server-signed): egg's actual rarityFloor + hatched
 *     Pixen's traits + tier (so VRF/RNG can stay off-chain pre-VRF
 *     integration; swap to VRF in v2 by replacing the signature flow
 *     with VRF callback).
 *
 *   The server's signing key (TRUSTED_SIGNER) authorizes:
 *     1. Egg's rarityFloor at breed time (could be on-chain via VRF v2)
 *     2. Hatch reveal: which tokenId the egg becomes + that token's traits
 */
contract PixensBreeding is Ownable2Step, ReentrancyGuard, Pausable {
    IERC721 public immutable pixens;       // PixensGenesis address
    PixensEggs public immutable eggs;      // PixensEggs address

    /** Address whose ECDSA signatures authorize off-chain-computed
     *  outcomes (egg rarity floor, hatch traits). Rotatable. */
    address public trustedSigner;

    /** Per-Pixen breeding state — parallels off-chain `getBreedingState`. */
    struct BreedState {
        uint8 breedsRemaining;   // starts at MAX_BREEDS, decrements on breed
        uint64 lastBredAt;       // block.timestamp at last breed
    }
    mapping(uint256 => BreedState) public breedState;

    uint8 public constant MAX_BREEDS_PER_PIXEN = 7;
    uint64 public constant BREED_COOLDOWN_SECONDS = 24 hours;

    /** Per-breed cost curve in WEI — R35 mainnet pricing. 7 entries for
     *  the 7-breed-per-Pixen cap. Total full lifecycle = 0.395 BNB
     *  (≈$229 @ $580/BNB). Curve scales rarity-chase pressure: cheap
     *  first breed for accessibility, exponential ceiling for whales.
     *  Owner can call setBreedCost() to tune post-launch. */
    uint256[7] public breedCostWei = [
        0.005 ether,    // breed #1 — accessible entry (~$3)
        0.010 ether,    // breed #2 (~$6)
        0.020 ether,    // breed #3 (~$12)
        0.040 ether,    // breed #4 (~$23)
        0.070 ether,    // breed #5 (~$40)
        0.100 ether,    // breed #6 (~$58)
        0.150 ether     // breed #7 — last breed of a Pixen's lifetime (~$87)
    ];

    /** Per-action nonces for replay protection on signed messages. */
    mapping(uint256 => uint256) public hatchNonce;     // nonce per egg
    mapping(uint256 => bool) public hatchClaimed;      // egg tokenId → claimed

    /** Per-(parentA,parentB,nonce) replay protection on breed signatures.
     *  Audit H-2 fix 2026-05-05: prevents server-double-sign replay even
     *  if cooldown elapses but signature expiry hasn't. */
    mapping(bytes32 => bool) public breedNonceUsed;

    event Bred(address indexed breeder, uint256 indexed parentA, uint256 indexed parentB, uint256 eggId, uint8 rarityFloor);
    event Hatched(address indexed owner, uint256 indexed eggId, uint256 indexed pixenId, uint8 finalTier, bytes32 traitsHash);
    event TrustedSignerUpdated(address indexed oldSigner, address indexed newSigner);
    event BreedCostUpdated(uint256[7] newCost);

    constructor(
        address pixens_,
        address eggs_,
        address trustedSigner_
    ) Ownable(msg.sender) {
        require(pixens_ != address(0) && eggs_ != address(0), "Zero address");
        pixens = IERC721(pixens_);
        eggs = PixensEggs(eggs_);
        trustedSigner = trustedSigner_;
    }

    // === BREED ===

    /**
     * Burn BNB to breed two owned Pixens into an Egg.
     *
     * Server-side rationale for signed `rarityFloor` instead of on-chain
     * computation: the rarity formula reads parent traits which live
     * off-chain (deterministic from tokenId via `nft/traits.ts`). Bridging
     * the full trait calc on-chain would be ~50k gas; signed pattern is
     * ~20k. v2 with Chainlink VRF can compute rarityFloor on-chain after
     * the parent trait registry is bridged.
     */
    function breed(
        uint256 parentA,
        uint256 parentB,
        uint8 signedRarityFloor,
        uint256 nonce,
        uint256 expiry,
        bytes calldata signature
    ) external payable nonReentrant whenNotPaused returns (uint256 eggId) {
        require(parentA != parentB, "Parents must differ");
        require(pixens.ownerOf(parentA) == msg.sender, "Not parent A owner");
        require(pixens.ownerOf(parentB) == msg.sender, "Not parent B owner");

        // Cost check — uses parent A's next-breed slot (matches off-chain spec).
        // Audit C-1 fix 2026-05-05: distinguish "never bred" (lastBredAt == 0)
        // from "exhausted" (breedsRemaining == 0 AND lastBredAt > 0). Old logic
        // reset to MAX every call once exhausted = infinite breeding bug.
        BreedState storage stateA = breedState[parentA];
        BreedState storage stateB = breedState[parentB];
        if (stateA.lastBredAt == 0 && stateA.breedsRemaining == 0) {
            stateA.breedsRemaining = MAX_BREEDS_PER_PIXEN;
        }
        if (stateB.lastBredAt == 0 && stateB.breedsRemaining == 0) {
            stateB.breedsRemaining = MAX_BREEDS_PER_PIXEN;
        }

        require(stateA.breedsRemaining > 0, "Parent A exhausted");
        require(stateB.breedsRemaining > 0, "Parent B exhausted");
        require(block.timestamp >= stateA.lastBredAt + BREED_COOLDOWN_SECONDS, "Parent A cooldown");
        require(block.timestamp >= stateB.lastBredAt + BREED_COOLDOWN_SECONDS, "Parent B cooldown");

        uint8 nextSlot = MAX_BREEDS_PER_PIXEN - stateA.breedsRemaining;
        uint256 cost = breedCostWei[nextSlot];
        require(msg.value >= cost, "Insufficient BNB");

        // Verify signed rarityFloor — server vouches for the off-chain calc.
        require(block.timestamp <= expiry, "Signature expired");
        bytes32 digest = keccak256(abi.encode(
            "PIXENS_BREED_RARITY_V1",
            address(this),
            block.chainid,
            msg.sender,
            parentA,
            parentB,
            signedRarityFloor,
            nonce,
            expiry
        ));
        require(SignedActionLib.verify(digest, signature, trustedSigner), "Bad signature");

        // Audit H-2 fix 2026-05-05: per-(parentA,parentB,nonce) replay
        // protection — prevents server-double-sign replay window.
        bytes32 nonceKey = keccak256(abi.encode(parentA, parentB, nonce));
        require(!breedNonceUsed[nonceKey], "Nonce used");
        breedNonceUsed[nonceKey] = true;

        // Decrement parents + record breed timestamp
        stateA.breedsRemaining -= 1;
        stateA.lastBredAt = uint64(block.timestamp);
        stateB.breedsRemaining -= 1;
        stateB.lastBredAt = uint64(block.timestamp);

        // Mint egg via the Eggs contract (this contract holds MINTER_ROLE there)
        eggId = eggs.mintEgg(msg.sender, parentA, parentB, signedRarityFloor);

        // Refund overpayment
        if (msg.value > cost) {
            (bool ok, ) = msg.sender.call{value: msg.value - cost}("");
            require(ok, "Refund failed");
        }

        emit Bred(msg.sender, parentA, parentB, eggId, signedRarityFloor);
    }

    // === HATCH (server-signed reveal — round 25 architecture) ===
    /**
     * Atomically:
     *   1. Verify trusted-server signature over (eggId, finalTier, traitsHash)
     *   2. Mint a new Pixen via PixensGenesis.hatchMint(msg.sender)
     *   3. Burn the egg
     *
     * Round 25 change: contract is the only authority that calls
     * Genesis.hatchMint. The trusted signer key (in Supabase) only
     * SIGNS — it does not hold owner authority on Genesis. Compromise
     * of Supabase = attacker can sign hatch reveals, but each reveal
     * still requires a valid egg ownership check at this contract.
     * Damage scope: lazy traits/tier on lawfully-owned eggs only.
     *
     * Caller must be the egg owner. The new Pixen tokenId is determined
     * AT TX TIME by Genesis.nextTokenId — server cannot predict it,
     * so it's NOT included in the signed digest.
     *
     * v2 plan: replace server signing with on-chain VRF callback for
     * fully trustless reveal.
     */
    function claimHatch(
        uint256 eggId,
        uint8 finalTier,
        bytes32 traitsHash,
        uint256 expiry,
        bytes calldata signature
    ) external nonReentrant whenNotPaused returns (uint256 hatchedPixenId) {
        require(!hatchClaimed[eggId], "Already hatched");
        require(eggs.ownerOf(eggId) == msg.sender, "Not egg owner");
        require(block.timestamp <= expiry, "Signature expired");

        uint256 nonce = hatchNonce[eggId]++;
        bytes32 digest = SignedActionLib.hatchRevealDigest(
            address(this),
            block.chainid,
            msg.sender,
            eggId,
            finalTier,
            traitsHash,
            nonce,
            expiry
        );
        require(SignedActionLib.verify(digest, signature, trustedSigner), "Bad signature");

        hatchClaimed[eggId] = true;
        // Atomic mint via Genesis.hatchMint (this contract = hatcher).
        hatchedPixenId = IPixensHatcher(address(pixens)).hatchMint(msg.sender);
        eggs.burnForHatch(eggId, hatchedPixenId);
        // Audit M-3 fix 2026-05-05: emit traitsHash for on-chain dispute trail.
        emit Hatched(msg.sender, eggId, hatchedPixenId, finalTier, traitsHash);
    }

    // === EMERGENCY STOP (audit recommendation) ===
    /** Pause/unpause breed + claimHatch. Owner-only. Used for emergency
     *  stop if a vulnerability is found post-deploy. View functions stay
     *  callable while paused. */
    function pause() external onlyOwner { _pause(); }
    function unpause() external onlyOwner { _unpause(); }

    // === OWNER FUNCTIONS ===

    function setTrustedSigner(address newSigner) external onlyOwner {
        require(newSigner != address(0), "Zero address");
        emit TrustedSignerUpdated(trustedSigner, newSigner);
        trustedSigner = newSigner;
    }

    function setBreedCost(uint256[7] calldata newCost) external onlyOwner {
        breedCostWei = newCost;
        emit BreedCostUpdated(newCost);
    }

    function withdraw(address payable to) external onlyOwner nonReentrant {
        uint256 balance = address(this).balance;
        require(balance > 0, "Nothing");
        (bool ok, ) = to.call{value: balance}("");
        require(ok, "Withdraw failed");
    }

    // === VIEW HELPERS ===

    function nextBreedCostFor(uint256 pixenId) external view returns (uint256) {
        BreedState memory s = breedState[pixenId];
        // Audit C-1 fix: never-bred (lastBredAt == 0) → full slots; exhausted
        // (breedsRemaining == 0 AND lastBredAt > 0) → return 0.
        uint8 remaining;
        if (s.lastBredAt == 0 && s.breedsRemaining == 0) {
            remaining = MAX_BREEDS_PER_PIXEN;
        } else {
            remaining = s.breedsRemaining;
        }
        if (remaining == 0) return 0;
        uint8 nextSlot = MAX_BREEDS_PER_PIXEN - remaining;
        return breedCostWei[nextSlot];
    }
}
