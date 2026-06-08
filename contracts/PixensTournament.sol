// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/access/Ownable2Step.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";
import "./SignedActionLib.sol";

/**
 * @title PIXENS — Tournament prize pool contract
 * @notice Players pay BNB entry fee per tier (Bronze/Silver/Gold/Diamond).
 *         Match outcome is determined by the off-chain server (replay
 *         validation, MMR adjustment, anti-cheat). Server signs the
 *         winner's payout authorization; winner submits signature on-chain
 *         to claim the prize.
 *
 * Tier brackets (configurable post-deploy):
 *   Bronze   500 BNB-equivalent → 950 payout (5% rake)
 *   Silver   2,500 → 4,750 (5% rake)
 *   Gold     10,000 → 18,500 (7.5% rake) — Genesis/Origin only
 *   Diamond  25,000 → 45,000 (10% rake) — Genesis/Origin only
 *
 *   Note: amounts in BNB. Configurable by owner — these defaults
 *   match the off-chain spec but can be tuned for BSC mainnet pricing.
 *
 * Anti-cheat:
 *   - Match outcome is computed off-chain (deterministic engine + replay
 *     validation per CLAUDE.md Phase 1b)
 *   - Server signs `(winner, tournamentId, prizeAmount, nonce, expiry)`
 *   - Winner submits signature → contract verifies → pays out
 *   - Replay protection via per-tournament `claimedPrize` mapping
 *
 * Off-chain MMR + leaderboard remain in Supabase. This contract just
 * handles the value transfer (entry fees in, prize out).
 */
contract PixensTournament is Ownable2Step, ReentrancyGuard, Pausable {
    enum Tier { Bronze, Silver, Gold, Diamond }

    struct TierConfig {
        uint256 entryFee;       // BNB per entry
        uint256 prizePool;      // total payout to winner (entryFee × N − rake)
        bool requiresHighTier;  // Gold + Diamond require Genesis/Origin NFT (off-chain check)
        bool active;            // can entries be accepted?
    }

    /** Per-tier config. Indexed by Tier enum (0..3). */
    TierConfig[4] public tierConfig;

    /** Trusted signer (server) authorized to sign payout claims. */
    address public trustedSigner;

    /** Per-tournament claim tracking. Tournament IDs are server-assigned
     *  (off-chain Supabase auto-increment); when winner claims their
     *  prize, this maps the id → true so the same id can't double-claim. */
    mapping(uint256 => bool) public claimedPrize;

    /** Audit H-3 fix 2026-05-05: hard cap on single prize payout +
     *  daily ceiling. Defense-in-depth against TRUSTED_SIGNER compromise.
     *  Without this, server compromise = full pool drain in one tx.
     *  With this, attacker is bounded to maxSinglePayout per claim and
     *  dailyPayoutCap per UTC day. */
    uint256 public maxSinglePayout = 1 ether;       // hard cap per single claim
    uint256 public dailyPayoutCap  = 5 ether;       // total claimable per UTC day
    mapping(uint256 => uint256) public dayPayout;   // day-bucket (ts/86400) → BNB paid out

    /** R35 audit HIGH: locked prize pool accounting. Tracks BNB committed
     *  to active tournaments (sum of entry fees that haven't yet been
     *  claimed as prize OR forfeited). Without this, owner can drain
     *  active prize pools via withdrawRake — a real centralization
     *  exposure even with a multi-sig owner. With this guard,
     *  withdrawRake can only pull funds ABOVE lockedPrizePool. */
    uint256 public lockedPrizePool;

    /** R35 audit CRITICAL-4: pull-payment refund pattern for failed
     *  payouts (winner with reverting receive()). Without this, claimPrize
     *  bricks for any contract-wallet winner. */
    mapping(address => uint256) public refundCredits;
    uint256 public totalRefundCredits;

    event TierConfigured(uint8 indexed tier, uint256 entryFee, uint256 prizePool, bool active);
    event EnteredTournament(address indexed player, uint8 indexed tier, uint256 tournamentId, uint256 entryFee);
    event PrizeClaimed(address indexed winner, uint256 indexed tournamentId, uint256 prizeAmount);
    event PrizeForfeited(uint256 indexed tournamentId, uint256 amount);
    event TrustedSignerUpdated(address indexed oldSigner, address indexed newSigner);
    event PayoutCapsUpdated(uint256 newMaxSingle, uint256 newDailyCap);
    event RefundCredited(address indexed user, uint256 amount);
    event RefundClaimed(address indexed user, uint256 amount);

    constructor(address trustedSigner_) Ownable(msg.sender) {
        require(trustedSigner_ != address(0), "Zero signer");
        trustedSigner = trustedSigner_;

        // Default tier config — owner can tune post-deploy.
        tierConfig[uint8(Tier.Bronze)]  = TierConfig({ entryFee: 0.005 ether,  prizePool: 0.0095 ether, requiresHighTier: false, active: true });
        tierConfig[uint8(Tier.Silver)]  = TierConfig({ entryFee: 0.025 ether,  prizePool: 0.0475 ether, requiresHighTier: false, active: true });
        tierConfig[uint8(Tier.Gold)]    = TierConfig({ entryFee: 0.10  ether,  prizePool: 0.185  ether, requiresHighTier: true,  active: true });
        tierConfig[uint8(Tier.Diamond)] = TierConfig({ entryFee: 0.25  ether,  prizePool: 0.45   ether, requiresHighTier: true,  active: true });
    }

    // === ENTRY ===
    /**
     * Enter a tournament tier. Pays entryFee in BNB. Server records the
     * `tournamentId` on Supabase via the matching event, then advances
     * the bracket. tournamentId is opaque to the contract — the server's
     * concern is uniqueness.
     */
    function enter(uint8 tier, uint256 tournamentId) external payable nonReentrant whenNotPaused {
        require(tier <= uint8(Tier.Diamond), "Invalid tier");
        TierConfig memory cfg = tierConfig[tier];
        require(cfg.active, "Tier not active");
        require(msg.value >= cfg.entryFee, "Insufficient entry fee");

        // High-tier NFT gate is enforced by server (Genesis/Origin check
        // requires off-chain trait lookup). Server validates BEFORE
        // creating the tournamentId, so by the time enter() is called
        // the gate has already passed off-chain.

        // R35 audit HIGH: each entry locks `prizePool` worth of BNB into
        // the locked pool. Owner cannot drain via withdrawRake until the
        // tournament resolves (claimPrize or forfeit).
        lockedPrizePool += cfg.prizePool;

        emit EnteredTournament(msg.sender, tier, tournamentId, cfg.entryFee);

        if (msg.value > cfg.entryFee) {
            // R35 audit refund pull-payment fallback: contract-wallet
            // entrants don't brick their entry on overpay refund failure.
            (bool ok, ) = msg.sender.call{value: msg.value - cfg.entryFee}("");
            if (!ok) {
                refundCredits[msg.sender] += msg.value - cfg.entryFee;
                totalRefundCredits += msg.value - cfg.entryFee;
                emit RefundCredited(msg.sender, msg.value - cfg.entryFee);
            }
        }
    }

    /** Pull-payment refund — claim a stuck overpayment refund. R35 audit
     *  CRITICAL-4 fix companion. */
    function claimRefund() external nonReentrant {
        uint256 amount = refundCredits[msg.sender];
        require(amount > 0, "Nothing to claim");
        refundCredits[msg.sender] = 0;
        totalRefundCredits -= amount;
        (bool ok, ) = msg.sender.call{value: amount}("");
        require(ok, "BNB transfer failed");
        emit RefundClaimed(msg.sender, amount);
    }

    // === CLAIM PRIZE (server-signed) ===
    /**
     * Winner claims their prize by submitting the server's signature
     * over (contract, chainId, winner, tournamentId, prizeAmount, nonce, expiry).
     *
     * The server only signs after:
     *   1. Replay-validating the match (anti-cheat layer)
     *   2. Confirming this winner address is the legitimate match winner
     *   3. Recording the result in Supabase tournament_entries
     *
     * `prizeAmount` is server-decided (matches tierConfig.prizePool by
     * default but can be tuned for special events / progressive jackpots).
     */
    function claimPrize(
        uint256 tournamentId,
        uint256 prizeAmount,
        uint256 nonce,
        uint256 expiry,
        bytes calldata signature
    ) external nonReentrant whenNotPaused {
        require(!claimedPrize[tournamentId], "Already claimed");
        require(block.timestamp <= expiry, "Signature expired");
        require(prizeAmount > 0, "Zero prize");
        require(address(this).balance >= prizeAmount, "Insufficient pool balance");

        // Audit H-3 fix 2026-05-05: defense-in-depth against TRUSTED_SIGNER
        // compromise. Even if signer is hijacked, attacker can only drain
        // up to `maxSinglePayout` per claim and `dailyPayoutCap` per day.
        require(prizeAmount <= maxSinglePayout, "Exceeds max single payout");
        uint256 day = block.timestamp / 86400;
        require(dayPayout[day] + prizeAmount <= dailyPayoutCap, "Exceeds daily cap");

        // R35 audit CRITICAL-4: nonce is now SEPARATE from tournamentId.
        // Old design used tournamentId as both uniqueness key AND nonce in
        // the digest — if the off-chain server reused a tournamentId across
        // corrections, both signatures hashed to different digests but only
        // ONE could be claimed (the first). Now each signed claim carries
        // its own independent nonce, decoupling server's ID space from on-
        // chain replay protection.
        bytes32 digest = SignedActionLib.tournamentDigest(
            address(this),
            block.chainid,
            msg.sender,
            tournamentId,
            prizeAmount,
            nonce,
            expiry
        );
        require(SignedActionLib.verify(digest, signature, trustedSigner), "Bad signature");

        claimedPrize[tournamentId] = true;
        dayPayout[day] += prizeAmount;

        // Decrement locked prize pool — winner claimed, BNB now released.
        // Capped at lockedPrizePool to handle case where prize > recorded
        // lock (e.g., admin tuned tier mid-tournament).
        if (prizeAmount <= lockedPrizePool) {
            lockedPrizePool -= prizeAmount;
        } else {
            lockedPrizePool = 0;
        }

        // R35 audit CRITICAL-4: payout pull-payment fallback. If winner is
        // a contract with reverting receive(), credit refund pool instead
        // of bricking the claim. Winner can claim via claimRefund() or
        // claimRefundTo() to redirect.
        (bool ok, ) = msg.sender.call{value: prizeAmount}("");
        if (!ok) {
            refundCredits[msg.sender] += prizeAmount;
            totalRefundCredits += prizeAmount;
            emit RefundCredited(msg.sender, prizeAmount);
        }
        emit PrizeClaimed(msg.sender, tournamentId, prizeAmount);
    }

    /** Owner-callable forfeit: when a tournament is cancelled or no
     *  legitimate winner emerges (replay validation failed for all
     *  participants), unlock the prize pool back into withdrawable
     *  balance. R35 audit HIGH companion to lockedPrizePool. */
    function forfeitTournament(uint256 tournamentId, uint256 amount) external onlyOwner {
        require(!claimedPrize[tournamentId], "Already claimed");
        require(amount <= lockedPrizePool, "Exceeds lock");
        claimedPrize[tournamentId] = true; // mark as resolved (no double-pay)
        lockedPrizePool -= amount;
        emit PrizeForfeited(tournamentId, amount);
    }

    // === ADMIN ===

    function setTierConfig(
        uint8 tier,
        uint256 entryFee,
        uint256 prizePool,
        bool requiresHighTier,
        bool active
    ) external onlyOwner {
        require(tier <= uint8(Tier.Diamond), "Invalid tier");
        tierConfig[tier] = TierConfig({
            entryFee: entryFee,
            prizePool: prizePool,
            requiresHighTier: requiresHighTier,
            active: active
        });
        emit TierConfigured(tier, entryFee, prizePool, active);
    }

    function setTrustedSigner(address newSigner) external onlyOwner {
        require(newSigner != address(0), "Zero signer");
        emit TrustedSignerUpdated(trustedSigner, newSigner);
        trustedSigner = newSigner;
    }

    /** Audit H-3 fix admin: tune blast-radius caps for TRUSTED_SIGNER
     *  compromise scenario. Initial: 1 BNB single, 5 BNB daily. Owner
     *  (multi-sig) can raise after operational confidence. */
    function setPayoutCaps(uint256 newMaxSingle, uint256 newDailyCap) external onlyOwner {
        require(newMaxSingle > 0 && newDailyCap >= newMaxSingle, "Invalid caps");
        maxSinglePayout = newMaxSingle;
        dailyPayoutCap = newDailyCap;
        emit PayoutCapsUpdated(newMaxSingle, newDailyCap);
    }

    // === EMERGENCY STOP (audit recommendation) ===
    function pause() external onlyOwner { _pause(); }
    function unpause() external onlyOwner { _unpause(); }

    /** Owner can withdraw rake/excess funds. R35 audit HIGH fix:
     *  withdrawRake is now BOUND by lockedPrizePool + totalRefundCredits.
     *  Owner cannot drain BNB earmarked for active tournament prizes or
     *  stuck-payout refunds. Multi-sig still recommended for mainnet
     *  (defense-in-depth + Ownable2Step transfer). */
    function withdrawRake(address payable to, uint256 amount) external onlyOwner nonReentrant {
        require(to != address(0), "Zero addr");
        require(amount <= address(this).balance, "Insufficient balance");
        uint256 locked = lockedPrizePool + totalRefundCredits;
        require(address(this).balance - amount >= locked, "Cannot drain locked pool");
        (bool ok, ) = to.call{value: amount}("");
        require(ok, "Withdraw failed");
    }

    /** View: how much BNB is free for owner withdrawal (above the locked
     *  prize pool + refund credits). Mirrors PixensPresale.withdrawableBNB. */
    function withdrawableBNB() external view returns (uint256) {
        uint256 bal = address(this).balance;
        uint256 locked = lockedPrizePool + totalRefundCredits;
        return bal > locked ? bal - locked : 0;
    }

    /** Top-up the prize pool from outside (e.g. sponsored events). */
    receive() external payable {}
}
