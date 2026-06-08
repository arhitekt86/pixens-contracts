// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/access/Ownable2Step.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "./SignedActionLib.sol";

/**
 * @title PIXENS — Verifiable Random Number Provider
 * @notice Provides on-demand randomness for game systems that need
 *         provably-fair rolls (mystery vault, breeding rarity floor,
 *         tournament bracket seeding).
 *
 * @dev    Two operating modes (toggle via `setMode` owner function):
 *
 *           MODE_SIGNED  (default for testnet)
 *             - Server holds a private key. Consumer requests random
 *               (this contract emits an event with requestId).
 *             - Server's off-chain process sees the event, generates
 *               a random 256-bit value, signs (requestId + value),
 *               and submits the signature on-chain via `fulfillSigned`.
 *             - Trust assumption: server is honest. Cheap + instant
 *               (no LINK token required).
 *
 *           MODE_VRF     (default for mainnet)
 *             - Integration with Chainlink VRF v2.5 (or whatever VRF
 *               provider is active on BSC at deploy time).
 *             - Requires LINK-funded subscription. Truly trustless
 *               randomness (verified by Chainlink network).
 *             - Implementation deferred until mainnet deploy — see
 *               `requestVrf` placeholder + integration notes.
 *
 *         Consumers (PixensBreeding, future MysteryVault, etc.) implement
 *         the `IRandomReceiver` interface and call `requestRandom`. They
 *         get the result via `onRandomFulfilled` callback.
 *
 *         Each request has a unique `requestId` → consumer mapping so
 *         the same provider can serve multiple consumers without
 *         conflict.
 */

interface IRandomReceiver {
    /** Called by PixensVRF when randomness is ready.
     *  @param requestId  the id returned from requestRandom
     *  @param randomWord 256-bit random value (treat as uint256)
     */
    function onRandomFulfilled(uint256 requestId, uint256 randomWord) external;
}

contract PixensVRF is Ownable2Step, ReentrancyGuard {
    enum Mode { Signed, VRF }
    Mode public mode = Mode.Signed;

    /** Trusted signer for MODE_SIGNED. Server holds the private key
     *  and signs (requestId, randomWord, expiry). */
    address public trustedSigner;

    /** Allowed consumers — only registered contracts can call requestRandom. */
    mapping(address => bool) public allowedConsumer;

    struct Request {
        address consumer;
        bool fulfilled;
        uint64 requestedAt;
    }
    mapping(uint256 => Request) public requests;
    uint256 public nextRequestId = 1;

    event RandomRequested(uint256 indexed requestId, address indexed consumer);
    event RandomFulfilled(uint256 indexed requestId, uint256 randomWord);
    event RandomFulfilledCallbackFailed(uint256 indexed requestId, uint256 randomWord);
    event RandomCancelled(uint256 indexed requestId, string reason);
    event ModeChanged(Mode newMode);
    event ConsumerAllowed(address indexed consumer, bool allowed);
    event TrustedSignerUpdated(address indexed oldSigner, address indexed newSigner);

    /** Per-request stored randomWord (for consumer pull-read fallback when
     *  the callback failed). R35 audit HIGH-7 fix companion. */
    mapping(uint256 => uint256) public fulfilledRandomWord;

    constructor(address trustedSigner_) Ownable(msg.sender) {
        require(trustedSigner_ != address(0), "Zero signer");
        trustedSigner = trustedSigner_;
    }

    // === REQUEST (called by consumers) ===

    function requestRandom() external returns (uint256 requestId) {
        require(allowedConsumer[msg.sender], "Consumer not allowed");
        requestId = nextRequestId++;
        requests[requestId] = Request({
            consumer: msg.sender,
            fulfilled: false,
            requestedAt: uint64(block.timestamp)
        });
        emit RandomRequested(requestId, msg.sender);
        // In MODE_VRF, this is where we'd call VRFCoordinator.requestRandomWords()
        // and store the VRF requestId → our requestId mapping. Deferred.
    }

    // === FULFILL — MODE_SIGNED path ===
    /**
     * Anyone can submit the server's signature on (requestId, randomWord,
     * expiry). The contract verifies the signature is from `trustedSigner`,
     * marks the request fulfilled, and forwards the random word to the
     * consumer's callback.
     *
     * Anyone-can-submit is intentional: it lets the server fire a single
     * tx OR allow consumers/users to settle their own request. Replay-safe
     * via the per-request `fulfilled` flag.
     */
    function fulfillSigned(
        uint256 requestId,
        uint256 randomWord,
        uint256 expiry,
        bytes calldata signature
    ) external nonReentrant {
        require(mode == Mode.Signed, "Wrong mode");
        Request storage r = requests[requestId];
        require(r.consumer != address(0), "Unknown request");
        require(!r.fulfilled, "Already fulfilled");
        require(block.timestamp <= expiry, "Signature expired");

        // R35 audit HIGH: re-check consumer is still allowed at fulfill
        // time. If admin disallowed the consumer mid-flight (e.g., security
        // incident), don't forward randomness to it — mark fulfilled with a
        // cancel flag so the request is closed cleanly.
        if (!allowedConsumer[r.consumer]) {
            r.fulfilled = true;
            emit RandomCancelled(requestId, "Consumer disallowed mid-flight");
            return;
        }

        bytes32 digest = keccak256(abi.encode(
            "PIXENS_VRF_FULFILL_V1",
            address(this),
            block.chainid,
            requestId,
            randomWord,
            expiry
        ));
        require(SignedActionLib.verify(digest, signature, trustedSigner), "Bad signature");

        // R35 audit HIGH-7 fix: try/catch on consumer callback. If the
        // consumer's callback reverts (bug, OOG, malicious self-reentry),
        // we still mark the request fulfilled and store the randomWord so
        // the consumer can read it back via fulfilledRandomWord[id]. Old
        // behavior bricked the request permanently — no recovery path.
        r.fulfilled = true;
        fulfilledRandomWord[requestId] = randomWord;
        emit RandomFulfilled(requestId, randomWord);

        try IRandomReceiver(r.consumer).onRandomFulfilled(requestId, randomWord) {
            // happy path
        } catch {
            // Consumer's callback failed — randomness is still recorded
            // on-chain, consumer can read fulfilledRandomWord[id] directly
            // when its bug is fixed.
            emit RandomFulfilledCallbackFailed(requestId, randomWord);
        }
    }

    /** Owner-callable cancel for stuck or stale requests. Marks the
     *  request fulfilled (no double-fulfill), prevents further callbacks.
     *  Use case: server outage leaves a request unsigned past any
     *  reasonable expiry; admin cancels so consumer's UX can proceed.
     *  R35 audit HIGH-7 fix companion. */
    function cancelRequest(uint256 requestId, string calldata reason) external onlyOwner {
        Request storage r = requests[requestId];
        require(r.consumer != address(0), "Unknown request");
        require(!r.fulfilled, "Already fulfilled");
        r.fulfilled = true;
        emit RandomCancelled(requestId, reason);
    }

    // === FULFILL — MODE_VRF path (Chainlink VRF callback) ===
    /**
     * Placeholder for Chainlink VRF v2.5 integration. When activated:
     *   1. Inherit from VRFConsumerBaseV2Plus
     *   2. Override fulfillRandomWords(requestId, randomWords)
     *   3. Look up internal requestId from Chainlink requestId
     *   4. Forward randomWords[0] to consumer's onRandomFulfilled
     *
     * Documented but unimplemented until mainnet deploy when LINK
     * funding + subscription setup is complete. Contract stays
     * functional in MODE_SIGNED until then.
     */
    function fulfillVrf(uint256 /* vrfRequestId */, uint256[] calldata /* randomWords */) external pure {
        revert("VRF mode not yet implemented; use MODE_SIGNED");
    }

    // === ADMIN ===

    function setMode(Mode newMode) external onlyOwner {
        mode = newMode;
        emit ModeChanged(newMode);
    }

    function setConsumerAllowed(address consumer, bool allowed) external onlyOwner {
        allowedConsumer[consumer] = allowed;
        emit ConsumerAllowed(consumer, allowed);
    }

    function setTrustedSigner(address newSigner) external onlyOwner {
        require(newSigner != address(0), "Zero signer");
        emit TrustedSignerUpdated(trustedSigner, newSigner);
        trustedSigner = newSigner;
    }
}
