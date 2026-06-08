// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/access/Ownable2Step.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC721/IERC721.sol";

interface IAggregatorV3 {
    function latestRoundData() external view returns (
        uint80 roundId,
        int256 answer,
        uint256 startedAt,
        uint256 updatedAt,
        uint80 answeredInRound
    );
    function decimals() external view returns (uint8);
}

/**
 * @title PIXENS — $PIXENS token presale
 * @notice 3-stage USD-priced presale on BSC. Pays in BNB, deposits ledger
 *         entries to `tokensOwed[buyer]`, claimable post-TGE once owner
 *         enables claims and points the contract at the deployed
 *         $PIXENS ERC-20.
 *
 * Key mechanics:
 *  - Stages have hard caps (token amounts) + start/end timestamps + APY.
 *    Stage advances either automatically (cap reached or end time passed
 *    on next buy attempt) or via owner `advanceStage()` (manual override).
 *  - Pricing is USD-fixed via Chainlink BNB/USD oracle. Stage 1 $0.018,
 *    Stage 2 $0.024, Stage 3 $0.030 (configurable at deploy time).
 *  - Pre-TGE auto-stake bonus: buyers who hold a Pixen NFT during the
 *    presale earn bonus tokens at the apy of their first-stake stage.
 *    Accrual is tokensOwed × apyBps × elapsed / 365d / 10000. Bonus is
 *    locked alongside the main allocation until claim.
 *  - 10% referral commission paid in **BNB** (liquid, not gated by TGE)
 *    credited to the referrer address passed in `buy(referrer)`. No
 *    referral if address(0) or self-referral. The 10% slice stays in
 *    the contract (NOT withdrawable by owner) until the referrer calls
 *    `claimReferral()` which transfers raw BNB to their wallet.
 *  - Unsold tokens roll over to the next stage's cap on advance — no
 *    refund path. After Stage 3 closes the presale ends.
 *  - No anti-whale per-wallet cap (matches Grega's spec).
 *  - Free claim post-TGE — no fee, no tax.
 *
 * Trust model:
 *  - Owner controls: advanceStage, setSaleToken, enableClaims, pause,
 *    setStageEndsAt, setOracle, withdrawBNB. Mainnet → Gnosis Safe.
 *  - No trusted signer needed — all state is on-chain.
 *  - Oracle is read-only; if Chainlink reports stale or zero/negative
 *    price the buy reverts.
 */
contract PixensPresale is Ownable2Step, Pausable, ReentrancyGuard {
    struct Stage {
        uint256 priceUsd_e18; // USD per token, 18 decimals (e.g. 18e15 = $0.018)
        uint256 cap;          // tokens (18 decimals)
        uint256 sold;         // tokens sold (18 decimals)
        uint64  startsAt;     // unix seconds
        uint64  endsAt;       // unix seconds
        uint16  apyBps;       // 10000 = 100% APY (auto-stake tier)
    }

    Stage[] public stages;
    /** Index into `stages`. When >= stages.length, presale has ended. */
    uint8 public currentStageId;

    /** $PIXENS ERC-20 — set post-TGE via setSaleToken(). claim() reverts
     *  while address(0). */
    IERC20 public saleToken;

    /** Genesis NFT — auto-stake gate. balanceOf(buyer) > 0 unlocks the
     *  apy-based pre-TGE bonus on bought tokens. */
    IERC721 public immutable genesisNft;

    /** Chainlink BNB/USD aggregator (8 decimals on BSC). Owner can swap
     *  in case of Chainlink incidents. */
    IAggregatorV3 public oracle;

    /** Oracle staleness threshold — buys revert if the latest price is
     *  older than this many seconds. Default 1 hour. Owner-tunable. */
    uint256 public oracleMaxStaleness = 3600;

    /** When true, claim() + claimReferral() succeed. Owner sets this
     *  alongside setSaleToken() at TGE. */
    bool public claimsEnabled;

    /** Per-buyer presale balance (18 decimals). Locked until claim. */
    mapping(address => uint256) public tokensOwed;

    /** Per-buyer auto-stake bonus accrued (18 decimals). Locked until
     *  claim. */
    mapping(address => uint256) public stakingRewards;

    /** Per-buyer first NFT-holding moment. 0 if user never held a Pixen
     *  during a buy. Used as the accrual start anchor. */
    mapping(address => uint256) public stakingActivatedAt;

    /** Per-buyer last accrual checkpoint. Updated on every buy/accrue/
     *  claim. */
    mapping(address => uint256) public lastAccruedAt;

    /** Per-buyer first-purchase stage index — locks the apy tier. ROUND
     *  35 AUDIT FIX: locked at FIRST BUY (regardless of NFT status), not
     *  at first-NFT-held buy. Old semantics let a buyer hold NFT during
     *  a stage-1 dust buy to lock 100% APY, then accumulate the real
     *  position in stages 2-3 without NFT, all earning at stage-1 rate.
     *  New semantics: tier represents "when you first put money in",
     *  bonus accrues only while the buyer holds an NFT, but the rate is
     *  fixed at first-buy stage regardless of when the NFT is held. */
    mapping(address => uint8) public buyerTier;
    mapping(address => bool)   public buyerTierLocked;

    /** Per-referrer pending BNB commission (wei). Paid in raw BNB on
     *  claimReferral() — NOT in $PIXENS. Claim is liquid (no TGE gate). */
    mapping(address => uint256) public referralBnbOwed;

    /** Pull-payment refund pattern (R35 audit fix CRITICAL-1). When a buy
     *  overshoots the stage cap and the buyer's address has a reverting
     *  receive() (e.g., contract wallet), the refund call would revert
     *  the entire buy — DoS-ing the final tokens of every stage. We now
     *  credit the refund instead, claimable via claimRefund(). */
    mapping(address => uint256) public refundCredits;

    /** Aggregate metrics (for views + dashboards). */
    uint256 public totalSold;             // tokens
    uint256 public totalReferralBnbOwed;  // BNB wei (sum of pending ref payouts)
    uint256 public totalStakingRewards;   // tokens (cumulative — never decreases on claim)
    uint256 public totalRaisedWei;        // BNB raised across all stages (gross, incl. ref slice)
    uint256 public totalRefundCredits;    // BNB wei (sum of pending pull-payment refunds)

    /** Referral claim deadline — unix seconds. After this, owner can
     *  sweep stale referral credits (recipient never claimed) to a
     *  treasury address. Defaults to 0 (no deadline; owner sets via
     *  setReferralClaimDeadline). Audit recommendation CRITICAL-3 — without
     *  this, a referrer with a permanently-broken receive() locks BNB
     *  forever. The deadline gives them ample time to claim before sweep. */
    uint256 public referralClaimDeadline;

    event StageAdded(uint8 indexed id, uint256 priceUsd_e18, uint256 cap, uint64 startsAt, uint64 endsAt, uint16 apyBps);
    /** `refBonusWei` is the BNB slice (10% of paidWei) credited to
     *  `referrer`. NOT a token amount — to keep the on-chain audit
     *  trail self-describing. */
    event Bought(address indexed buyer, uint8 indexed stageId, uint256 paidWei, uint256 tokens, address indexed referrer, uint256 refBonusWei);
    event Claimed(address indexed user, uint256 mainAmount, uint256 stakingAmount);
    /** BNB payout — `amount` is wei. */
    event ReferralClaimed(address indexed referrer, uint256 amount);
    event StageAdvanced(uint8 from, uint8 to);
    event StageEndsAtUpdated(uint8 indexed id, uint64 oldEndsAt, uint64 newEndsAt);
    event SaleTokenSet(address token);
    event ClaimsEnabled();
    event OracleUpdated(address oldOracle, address newOracle);
    event OracleStalenessUpdated(uint256 oldValue, uint256 newValue);
    event BNBWithdrawn(address indexed to, uint256 amount);
    event RefundCredited(address indexed buyer, uint256 amount);
    event RefundClaimed(address indexed buyer, uint256 amount);
    event ReferralClaimedTo(address indexed referrer, address indexed to, uint256 amount);
    event ReferralClaimDeadlineSet(uint256 oldDeadline, uint256 newDeadline);
    event ReferralStaleSwept(address indexed referrer, address indexed to, uint256 amount);

    constructor(
        address _genesisNft,
        address _oracle,
        Stage[] memory _stages
    ) Ownable(msg.sender) {
        require(_genesisNft != address(0), "Zero NFT");
        require(_oracle != address(0), "Zero oracle");
        require(_stages.length > 0, "No stages");
        require(_stages.length <= 10, "Too many stages");

        genesisNft = IERC721(_genesisNft);
        oracle = IAggregatorV3(_oracle);

        for (uint256 i = 0; i < _stages.length; i++) {
            Stage memory s = _stages[i];
            require(s.priceUsd_e18 > 0, "Zero price");
            require(s.cap > 0, "Zero cap");
            require(s.endsAt > s.startsAt, "endsAt <= startsAt");
            // R35 audit CRITICAL-2: APY cap aligned with documented economic
            // intent (max 100% APY). Old cap of 500% was a sanity margin that
            // exceeded design — a whale holding NFT through full presale would
            // have earned 5× their bought tokens at the high cap. 100% locks
            // the bonus at "double your stage-1 buy if held all year".
            require(s.apyBps <= 10_000, "APY > 100%");
            require(s.sold == 0, "sold must be 0");
            stages.push(s);
            emit StageAdded(uint8(i), s.priceUsd_e18, s.cap, s.startsAt, s.endsAt, s.apyBps);
        }
    }

    // ── BUY ──────────────────────────────────────────────────────────────

    /**
     * Buy $PIXENS in the current stage with BNB. Auto-stake activates if
     * the buyer holds a Pixen NFT (balanceOf > 0); accrual rate locks at
     * the first-stake stage's apy. Subsequent buys (any stage) compound
     * onto the same tokensOwed balance and use the locked rate.
     *
     * Optional `referrer` credits 10% of the bought tokens to the
     * referrer's pending balance. Self-referral and address(0) are
     * silently ignored (no revert — keeps gas cheap).
     */
    function buy(address referrer) external payable nonReentrant whenNotPaused {
        require(msg.value > 0, "Zero value");
        _maybeAdvanceStage();
        require(currentStageId < stages.length, "Presale ended");

        Stage storage s = stages[currentStageId];
        require(block.timestamp >= s.startsAt, "Stage not started");
        require(block.timestamp < s.endsAt, "Stage ended");
        require(s.sold < s.cap, "Stage sold out");

        uint256 bnbUsd_e8 = _readOracle();
        // USD value of msg.value, normalized to 18 decimals.
        // msg.value [wei = 18 dec BNB] × bnbUsd_e8 [USD with 8 dec] / 1e8 = USD with 18 dec
        uint256 usdValue_e18 = (msg.value * bnbUsd_e8) / 1e8;
        // tokens (18 dec) = usdValue_e18 × 1e18 / priceUsd_e18
        uint256 tokens = (usdValue_e18 * 1e18) / s.priceUsd_e18;
        require(tokens > 0, "Below min buy");

        // Cap-fit: only sell up to the remaining stage cap. Compute the
        // refund for any excess BNB so partial-cap buys work cleanly.
        uint256 remaining = s.cap - s.sold;
        uint256 refundWei = 0;
        if (tokens > remaining) {
            // Scale msg.value down proportionally to the tokens that fit.
            uint256 acceptedWei = (msg.value * remaining) / tokens;
            refundWei = msg.value - acceptedWei;
            tokens = remaining;
        }

        // Accrue BEFORE balance updates so the bonus rate uses the pre-
        // buy balance.
        _accrue(msg.sender);

        s.sold += tokens;
        totalSold += tokens;
        totalRaisedWei += msg.value - refundWei;
        tokensOwed[msg.sender] += tokens;

        // R35 audit CRITICAL-3 fix: buyerTier locks on FIRST BUY (regardless
        // of NFT status). Old semantics gated tier-lock on NFT-held buys,
        // letting users hold NFT for one stage-1 dust buy to lock 100% APY,
        // then accumulate the real position in later stages without NFT.
        // New semantics: tier = "when did you first put money in" (rewards
        // genuine early entry); accrual gates on NFT ownership separately.
        if (!buyerTierLocked[msg.sender]) {
            buyerTier[msg.sender] = currentStageId;
            buyerTierLocked[msg.sender] = true;
        }
        // Activate auto-stake clock on first NFT-held buy. Accrual itself
        // pauses any time balanceOf == 0 (see _accrue), so the rate is
        // effectively NFT-gated even though buyerTier is set on first buy.
        if (genesisNft.balanceOf(msg.sender) > 0) {
            if (stakingActivatedAt[msg.sender] == 0) {
                stakingActivatedAt[msg.sender] = block.timestamp;
                lastAccruedAt[msg.sender] = block.timestamp;
            }
        }

        // 10% BNB referral commission — paid from the BNB the BUYER
        // sent. Earmarked in the contract (not withdrawable by owner via
        // withdrawBNB) until the referrer claims. Liquid, no TGE gate.
        uint256 acceptedWei = msg.value - refundWei;
        uint256 refBonusWei = 0;
        if (referrer != address(0) && referrer != msg.sender) {
            refBonusWei = (acceptedWei * 10) / 100;
            referralBnbOwed[referrer] += refBonusWei;
            totalReferralBnbOwed += refBonusWei;
        }

        emit Bought(msg.sender, currentStageId, acceptedWei, tokens, referrer, refBonusWei);

        // R35 audit CRITICAL-1 fix: refund pull-payment instead of revert.
        // A buyer with reverting receive() (contract wallet, multisig, etc.)
        // would otherwise DoS the final tokens of every stage. We credit the
        // refund and the buyer claims via claimRefund() at their convenience.
        if (refundWei > 0) {
            (bool ok, ) = msg.sender.call{value: refundWei}("");
            if (!ok) {
                refundCredits[msg.sender] += refundWei;
                totalRefundCredits += refundWei;
                emit RefundCredited(msg.sender, refundWei);
            }
        }

        // Auto-advance if cap fully consumed.
        if (s.sold >= s.cap) {
            _advanceStage();
        }
    }

    /** Pull-payment refund — claim a stuck refund credit if the buy()
     *  transfer failed (e.g., contract wallet's receive() reverted). */
    function claimRefund() external nonReentrant {
        uint256 amount = refundCredits[msg.sender];
        require(amount > 0, "Nothing to claim");
        refundCredits[msg.sender] = 0;
        totalRefundCredits -= amount;
        (bool ok, ) = msg.sender.call{value: amount}("");
        require(ok, "BNB transfer failed");
        emit RefundClaimed(msg.sender, amount);
    }

    // ── AUTO-STAKE ACCRUAL ───────────────────────────────────────────────

    /** Anyone-callable. Forces accrual checkpoint update. Useful for
     *  off-chain dashboards that want fresh on-chain state.
     *  R35 audit CRITICAL-3 fix: pokeStaking no longer locks buyerTier.
     *  Tier is locked at first buy() only; this function is now pure
     *  accrue + auto-stake clock activation (no tier mutation). */
    function pokeStaking(address user) external whenNotPaused {
        _accrue(user);
        if (
            stakingActivatedAt[user] == 0 &&
            tokensOwed[user] > 0 &&
            genesisNft.balanceOf(user) > 0
        ) {
            stakingActivatedAt[user] = block.timestamp;
            lastAccruedAt[user] = block.timestamp;
        }
    }

    function _accrue(address user) internal {
        if (stakingActivatedAt[user] == 0) return;
        // Accrual freezes (without erasing past balance) when NFT is sold.
        // lastAccruedAt resets so re-acquisition resumes from now.
        if (genesisNft.balanceOf(user) == 0) {
            lastAccruedAt[user] = block.timestamp;
            return;
        }
        uint256 elapsed = block.timestamp - lastAccruedAt[user];
        if (elapsed == 0) return;
        uint16 apy = stages[buyerTier[user]].apyBps;
        if (apy == 0) {
            lastAccruedAt[user] = block.timestamp;
            return;
        }
        uint256 accrued = (tokensOwed[user] * apy * elapsed) / 365 days / 10000;
        if (accrued > 0) {
            stakingRewards[user] += accrued;
            totalStakingRewards += accrued;
        }
        lastAccruedAt[user] = block.timestamp;
    }

    /** Pure view of the user's pending staking reward including the
     *  unaccrued slice from lastAccruedAt to now. Includes already-banked
     *  stakingRewards. */
    function pendingStakingRewards(address user) external view returns (uint256) {
        if (stakingActivatedAt[user] == 0) return stakingRewards[user];
        if (genesisNft.balanceOf(user) == 0) return stakingRewards[user];
        uint256 elapsed = block.timestamp - lastAccruedAt[user];
        if (elapsed == 0) return stakingRewards[user];
        uint16 apy = stages[buyerTier[user]].apyBps;
        if (apy == 0) return stakingRewards[user];
        uint256 accrued = (tokensOwed[user] * apy * elapsed) / 365 days / 10000;
        return stakingRewards[user] + accrued;
    }

    // ── CLAIM ────────────────────────────────────────────────────────────

    function claim() external nonReentrant whenNotPaused {
        require(claimsEnabled, "Claims not enabled");
        require(address(saleToken) != address(0), "Sale token not set");
        _accrue(msg.sender);
        uint256 main = tokensOwed[msg.sender];
        uint256 staking = stakingRewards[msg.sender];
        uint256 total = main + staking;
        require(total > 0, "Nothing to claim");
        tokensOwed[msg.sender] = 0;
        stakingRewards[msg.sender] = 0;
        require(saleToken.transfer(msg.sender, total), "Transfer failed");
        emit Claimed(msg.sender, main, staking);
    }

    /** Claim accrued BNB referral commission. Liquid — NOT gated by TGE
     *  / claimsEnabled / saleToken. Referrers get their 10% in raw BNB
     *  immediately after each ref'd buy lands. */
    function claimReferral() external nonReentrant whenNotPaused {
        uint256 amount = referralBnbOwed[msg.sender];
        require(amount > 0, "Nothing to claim");
        require(address(this).balance >= amount, "Insufficient BNB pool");
        referralBnbOwed[msg.sender] = 0;
        totalReferralBnbOwed -= amount;
        (bool ok, ) = msg.sender.call{value: amount}("");
        require(ok, "BNB transfer failed");
        emit ReferralClaimed(msg.sender, amount);
    }

    /** Claim referral commission to an alternate destination. R35 audit
     *  CRITICAL-3 fix: lets a referrer whose primary address can't receive
     *  BNB (e.g., contract with reverting receive()) redirect the payout
     *  to a payable EOA. They call this from the original referrer
     *  address; the credit decrements from referralBnbOwed[msg.sender]
     *  but the BNB lands at `to`. Without this path a referrer with a
     *  permanently-broken receive() would lock their share forever. */
    function claimReferralTo(address payable to) external nonReentrant whenNotPaused {
        require(to != address(0), "Zero addr");
        uint256 amount = referralBnbOwed[msg.sender];
        require(amount > 0, "Nothing to claim");
        require(address(this).balance >= amount, "Insufficient BNB pool");
        referralBnbOwed[msg.sender] = 0;
        totalReferralBnbOwed -= amount;
        (bool ok, ) = to.call{value: amount}("");
        require(ok, "BNB transfer failed");
        emit ReferralClaimedTo(msg.sender, to, amount);
    }

    /** Owner sweep — recover stale referral credits whose recipient never
     *  claimed past the configured deadline. R35 audit CRITICAL-3 cleanup
     *  path. Only callable AFTER referralClaimDeadline is set AND elapsed.
     *  Without a deadline (default 0), owner cannot sweep — referrer keeps
     *  unlimited claim window. */
    function sweepStaleReferral(address referrer, address payable to) external onlyOwner nonReentrant {
        require(referralClaimDeadline > 0, "Deadline not set");
        require(block.timestamp >= referralClaimDeadline, "Deadline not reached");
        require(to != address(0), "Zero addr");
        uint256 amount = referralBnbOwed[referrer];
        require(amount > 0, "Nothing to sweep");
        referralBnbOwed[referrer] = 0;
        totalReferralBnbOwed -= amount;
        (bool ok, ) = to.call{value: amount}("");
        require(ok, "BNB transfer failed");
        emit ReferralStaleSwept(referrer, to, amount);
    }

    /** Owner sets the referral claim deadline. Only mutable monotonically
     *  forward (cannot shorten an already-set deadline) so a referrer who
     *  saw "deadline = T" cannot have it pulled in. */
    function setReferralClaimDeadline(uint256 newDeadline) external onlyOwner {
        require(newDeadline > block.timestamp, "Deadline in past");
        require(newDeadline >= referralClaimDeadline, "Cannot shorten");
        emit ReferralClaimDeadlineSet(referralClaimDeadline, newDeadline);
        referralClaimDeadline = newDeadline;
    }

    // ── STAGE MGMT ───────────────────────────────────────────────────────

    function _maybeAdvanceStage() internal {
        if (currentStageId >= stages.length) return;
        Stage storage s = stages[currentStageId];
        // Auto-advance on time elapsed. Cap-based advance happens at end
        // of buy() after the sale lands.
        if (block.timestamp >= s.endsAt) {
            _advanceStage();
        }
    }

    /** Owner manual override. Useful when the team wants to close a
     *  stage early (extraordinary demand) or before a marketing pause. */
    function advanceStage() external onlyOwner {
        require(currentStageId < stages.length, "Presale ended");
        _advanceStage();
    }

    function _advanceStage() internal {
        uint8 from = currentStageId;
        require(from < stages.length, "No more stages");

        // Roll over unsold tokens to the next stage's cap.
        if (from + 1 < stages.length) {
            uint256 unsold = stages[from].cap - stages[from].sold;
            if (unsold > 0) {
                stages[from + 1].cap += unsold;
                stages[from].cap = stages[from].sold;
            }
            currentStageId = from + 1;
            // If the next stage's startsAt is in the past (deploy-config
            // assumption), pull it forward to now so block.timestamp >=
            // startsAt holds. endsAt is preserved verbatim.
            if (stages[currentStageId].startsAt < block.timestamp) {
                stages[currentStageId].startsAt = uint64(block.timestamp);
            }
        } else {
            currentStageId = uint8(stages.length); // sentinel — presale ended
        }
        emit StageAdvanced(from, currentStageId);
    }

    function setStageEndsAt(uint8 stageId, uint64 endsAt) external onlyOwner {
        require(stageId < stages.length, "Bad stage");
        require(endsAt > stages[stageId].startsAt, "endsAt <= startsAt");
        emit StageEndsAtUpdated(stageId, stages[stageId].endsAt, endsAt);
        stages[stageId].endsAt = endsAt;
    }

    // ── ADMIN ────────────────────────────────────────────────────────────

    /** Set $PIXENS ERC-20 address post-TGE. Required before claim() can
     *  succeed. Must be called BEFORE enableClaims(). */
    function setSaleToken(address token) external onlyOwner {
        require(token != address(0), "Zero token");
        saleToken = IERC20(token);
        emit SaleTokenSet(token);
    }

    /** Open the claim window. saleToken must be set. Owner is expected
     *  to have transferred enough $PIXENS to cover totalSold +
     *  totalReferralOwed + totalStakingRewards into this contract before
     *  flipping this flag. */
    function enableClaims() external onlyOwner {
        require(address(saleToken) != address(0), "Sale token not set");
        claimsEnabled = true;
        emit ClaimsEnabled();
    }

    function setOracle(address newOracle) external onlyOwner {
        require(newOracle != address(0), "Zero oracle");
        emit OracleUpdated(address(oracle), newOracle);
        oracle = IAggregatorV3(newOracle);
    }

    function setOracleStaleness(uint256 maxStalenessSeconds) external onlyOwner {
        require(maxStalenessSeconds >= 60 && maxStalenessSeconds <= 1 days, "Out of range");
        emit OracleStalenessUpdated(oracleMaxStaleness, maxStalenessSeconds);
        oracleMaxStaleness = maxStalenessSeconds;
    }

    /** Owner withdraws BNB raised during presale to a treasury wallet.
     *  CRITICAL: cannot drain below `totalReferralBnbOwed + totalRefundCredits`
     *  so referrers' pending claims AND stuck-refund credits stay solvent.
     *  Both pools are earmarked, not part of withdrawable revenue. */
    function withdrawBNB(address payable to, uint256 amount) external onlyOwner nonReentrant {
        require(to != address(0), "Zero addr");
        require(amount <= address(this).balance, "Insufficient");
        uint256 lockedPool = totalReferralBnbOwed + totalRefundCredits;
        require(address(this).balance - amount >= lockedPool, "Cannot drain locked pool");
        (bool ok, ) = to.call{value: amount}("");
        require(ok, "Withdraw failed");
        emit BNBWithdrawn(to, amount);
    }

    /** Owner-callable view: how much BNB is free for withdrawal (above
     *  the locked referral + refund pools). UI / treasury bot reads this
     *  before scheduling withdrawals. */
    function withdrawableBNB() external view returns (uint256) {
        uint256 bal = address(this).balance;
        uint256 locked = totalReferralBnbOwed + totalRefundCredits;
        return bal > locked ? bal - locked : 0;
    }

    function pause() external onlyOwner { _pause(); }
    function unpause() external onlyOwner { _unpause(); }

    // ── VIEWS ────────────────────────────────────────────────────────────

    function _readOracle() internal view returns (uint256 priceE8) {
        (, int256 answer,, uint256 updatedAt,) = oracle.latestRoundData();
        require(answer > 0, "Bad oracle answer");
        require(block.timestamp - updatedAt <= oracleMaxStaleness, "Stale oracle");
        return uint256(answer);
    }

    /** Returns the live BNB/USD price with 8 decimals (e.g. 58000000000
     *  = $580.00). Frontend reads this for the YOU PAY → YOU RECEIVE
     *  preview without a separate oracle subscription. */
    function bnbUsdPrice_e8() external view returns (uint256) {
        return _readOracle();
    }

    function getStage(uint8 stageId) external view returns (Stage memory) {
        require(stageId < stages.length, "Bad stage");
        return stages[stageId];
    }

    /** Returns the current stage if still active, or stages[last] if
     *  the presale has ended (sentinel currentStageId == stages.length). */
    function getCurrentStage() external view returns (uint8 id, Stage memory stage) {
        if (currentStageId >= stages.length) {
            id = uint8(stages.length - 1);
        } else {
            id = currentStageId;
        }
        stage = stages[id];
    }

    function stageCount() external view returns (uint256) {
        return stages.length;
    }

    function presaleEnded() external view returns (bool) {
        return currentStageId >= stages.length;
    }
}
