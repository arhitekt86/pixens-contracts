// PIXENS — PixensPresale.sol tests
//
// Coverage:
//   - Stage initialization + bounds
//   - buy() math (BNB + Chainlink → tokens), cap-fit refund
//   - Auto-stake activation, NFT-gate, accrual, freeze on NFT-sell
//   - Stage advancement (auto on time, auto on cap, manual)
//   - Roll-over of unsold tokens
//   - Referral 10% commission, self-referral guard
//   - claim() + claimReferral() require sequence
//   - Pause + access control + oracle staleness
//
// Run: pnpm test (filter: --grep PixensPresale)

import { expect } from 'chai';
import { ethers } from 'hardhat';
import {
  PixensPresale,
  PixensGenesis,
  MockChainlinkAggregator,
  MockERC20,
} from '../typechain-types';

const PIXEN_BASE = 'https://pixens.io/api/nft/pixen/';
const ROYALTY_BPS = 250;
// Chainlink BNB/USD with 8 decimals — $580.00 = 58,000,000,000
const ORACLE_INITIAL_PRICE = 58_000_000_000n;

// 18-decimal USD price encoding
const USD = (whole: string) => ethers.parseUnits(whole, 18);

interface StageInput {
  priceUsd_e18: bigint;
  cap: bigint;
  sold: bigint;
  startsAt: bigint;
  endsAt: bigint;
  apyBps: bigint;
}

async function deployPresale(opts: {
  stageDuration?: number;       // seconds — default 600 (10 min)
  caps?: [bigint, bigint, bigint];
  prices?: [bigint, bigint, bigint];
  apys?: [bigint, bigint, bigint];
  startOffset?: number;
} = {}): Promise<{
  presale: PixensPresale;
  genesis: PixensGenesis;
  oracle: MockChainlinkAggregator;
  saleToken: MockERC20;
  deployer: any;
  alice: any;
  bob: any;
  carol: any;
  stages: StageInput[];
}> {
  const [deployer, alice, bob, carol] = await ethers.getSigners();

  const Genesis = await ethers.getContractFactory('PixensGenesis');
  const genesis = await Genesis.deploy(PIXEN_BASE, deployer.address, ROYALTY_BPS) as unknown as PixensGenesis;
  await genesis.waitForDeployment();

  const Oracle = await ethers.getContractFactory('MockChainlinkAggregator');
  const oracle = await Oracle.deploy(ORACLE_INITIAL_PRICE) as unknown as MockChainlinkAggregator;
  await oracle.waitForDeployment();

  const Token = await ethers.getContractFactory('MockERC20');
  const saleToken = await Token.deploy('PIXENS', 'PIXENS') as unknown as MockERC20;
  await saleToken.waitForDeployment();

  const now = (await ethers.provider.getBlock('latest'))!.timestamp;
  const startsAt = BigInt(now + (opts.startOffset ?? 0));
  const dur = BigInt(opts.stageDuration ?? 600);
  const caps = opts.caps ?? [
    ethers.parseEther('60000000'),
    ethers.parseEther('80000000'),
    ethers.parseEther('60000000'),
  ];
  const prices = opts.prices ?? [
    ethers.parseUnits('0.018', 18),
    ethers.parseUnits('0.024', 18),
    ethers.parseUnits('0.030', 18),
  ];
  const apys = opts.apys ?? [10000n, 7500n, 5000n];

  const stages: StageInput[] = [
    {
      priceUsd_e18: prices[0], cap: caps[0], sold: 0n,
      startsAt, endsAt: startsAt + dur, apyBps: apys[0],
    },
    {
      priceUsd_e18: prices[1], cap: caps[1], sold: 0n,
      startsAt: startsAt + dur, endsAt: startsAt + dur * 2n, apyBps: apys[1],
    },
    {
      priceUsd_e18: prices[2], cap: caps[2], sold: 0n,
      startsAt: startsAt + dur * 2n, endsAt: startsAt + dur * 3n, apyBps: apys[2],
    },
  ];

  const Presale = await ethers.getContractFactory('PixensPresale');
  const presale = await Presale.deploy(
    await genesis.getAddress(),
    await oracle.getAddress(),
    stages,
  ) as unknown as PixensPresale;
  await presale.waitForDeployment();

  return { presale, genesis, oracle, saleToken, deployer, alice, bob, carol, stages };
}

async function jumpTo(ts: number | bigint): Promise<void> {
  await ethers.provider.send('evm_setNextBlockTimestamp', [Number(ts)]);
  await ethers.provider.send('evm_mine', []);
}

async function jumpBy(seconds: number | bigint): Promise<void> {
  const now = (await ethers.provider.getBlock('latest'))!.timestamp;
  await jumpTo(BigInt(now) + BigInt(seconds) + 1n);
}

describe('PixensPresale — basic buy + math', () => {
  it('buys correct token amount: 1 BNB at $580 / $0.018 ≈ 32,222 tokens', async () => {
    const { presale, alice } = await deployPresale();
    await jumpBy(0); // ensure stage 1 startsAt has passed

    const expected = (ethers.parseEther('1') * ORACLE_INITIAL_PRICE) / 100_000_000n
      * (10n ** 18n) / ethers.parseUnits('0.018', 18);

    const tx = await presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('1') });
    await tx.wait();

    const owed = await presale.tokensOwed(alice.address);
    expect(owed).to.equal(expected);
    // Sanity: ~32,222 with 18 decimals
    expect(Number(ethers.formatEther(owed))).to.be.closeTo(32222.22, 1);
  });

  it('rejects zero-value buy', async () => {
    const { presale, alice } = await deployPresale();
    await expect(
      presale.connect(alice).buy(ethers.ZeroAddress, { value: 0 })
    ).to.be.revertedWith('Zero value');
  });

  it('updates totalSold + totalRaisedWei aggregates', async () => {
    const { presale, alice, bob } = await deployPresale();
    await presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('1') });
    await presale.connect(bob).buy(ethers.ZeroAddress, { value: ethers.parseEther('2') });

    expect(await presale.totalRaisedWei()).to.equal(ethers.parseEther('3'));
    const aliceOwed = await presale.tokensOwed(alice.address);
    const bobOwed = await presale.tokensOwed(bob.address);
    expect(await presale.totalSold()).to.equal(aliceOwed + bobOwed);
  });

  it('accumulates tokensOwed on multiple buys by same wallet', async () => {
    const { presale, alice } = await deployPresale();
    await presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('1') });
    const after1 = await presale.tokensOwed(alice.address);
    await presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('1') });
    const after2 = await presale.tokensOwed(alice.address);
    expect(after2).to.equal(after1 * 2n);
  });
});

describe('PixensPresale — cap-fit + refund', () => {
  it('refunds excess BNB when buy exceeds remaining cap', async () => {
    // Cap stage 1 at 1000 tokens so a single 1 BNB buy hits the cap
    const tinyCap = ethers.parseEther('1000');
    const { presale, alice } = await deployPresale({
      caps: [tinyCap, ethers.parseEther('1000'), ethers.parseEther('1000')],
    });

    const balBefore = await ethers.provider.getBalance(alice.address);
    const tx = await presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('1') });
    const receipt = await tx.wait();
    const gas = receipt!.gasUsed * receipt!.gasPrice;
    const balAfter = await ethers.provider.getBalance(alice.address);

    expect(await presale.tokensOwed(alice.address)).to.equal(tinyCap);

    // Alice's net spend should be much less than 1 BNB (cap was tiny).
    // Approximate: 1000 tokens × $0.018 = $18 ≈ 0.031 BNB at $580.
    const spent = balBefore - balAfter - gas;
    expect(spent).to.be.lessThan(ethers.parseEther('0.05'));
    // And current stage should now be sold out → advanced.
    expect(await presale.currentStageId()).to.equal(1n);
  });
});

describe('PixensPresale — referral commission (BNB payout)', () => {
  it('credits 10% of buyer BNB to referrer (in wei)', async () => {
    const { presale, alice, bob } = await deployPresale();
    const value = ethers.parseEther('1');
    await presale.connect(alice).buy(bob.address, { value });

    const refOwed = await presale.referralBnbOwed(bob.address);
    expect(refOwed).to.equal(value / 10n);
    expect(await presale.totalReferralBnbOwed()).to.equal(refOwed);
  });

  it('claimReferral pays raw BNB, no claimsEnabled / saleToken gate', async () => {
    const { presale, alice, bob } = await deployPresale();
    const value = ethers.parseEther('1');
    await presale.connect(alice).buy(bob.address, { value });

    const beforeBal = await ethers.provider.getBalance(bob.address);
    const tx = await presale.connect(bob).claimReferral();
    const r = await tx.wait();
    const gas = r!.gasUsed * r!.gasPrice;
    const afterBal = await ethers.provider.getBalance(bob.address);

    // Bob got 0.1 BNB minus gas
    expect(afterBal - beforeBal).to.equal(value / 10n - gas);
    expect(await presale.referralBnbOwed(bob.address)).to.equal(0);
    expect(await presale.totalReferralBnbOwed()).to.equal(0);
  });

  it('ignores self-referral silently', async () => {
    const { presale, alice } = await deployPresale();
    await presale.connect(alice).buy(alice.address, { value: ethers.parseEther('1') });
    expect(await presale.referralBnbOwed(alice.address)).to.equal(0);
    expect(await presale.tokensOwed(alice.address)).to.be.gt(0);
  });

  it('ignores zero-address referrer', async () => {
    const { presale, alice } = await deployPresale();
    await presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('1') });
    expect(await presale.totalReferralBnbOwed()).to.equal(0);
  });

  it('withdrawBNB cannot drain below totalReferralBnbOwed', async () => {
    const { presale, alice, bob, deployer } = await deployPresale();
    await presale.connect(alice).buy(bob.address, { value: ethers.parseEther('1') });
    const refOwed = await presale.referralBnbOwed(bob.address);
    const withdrawable = await presale.withdrawableBNB();
    expect(withdrawable).to.equal(ethers.parseEther('1') - refOwed);

    // Try to drain below the ref pool — should revert
    await expect(
      presale.connect(deployer).withdrawBNB(deployer.address, ethers.parseEther('1'))
    ).to.be.revertedWith('Cannot drain locked pool');

    // Withdrawing exactly the withdrawable amount works
    await presale.connect(deployer).withdrawBNB(deployer.address, withdrawable);
    expect(await ethers.provider.getBalance(await presale.getAddress())).to.equal(refOwed);
  });
});

describe('PixensPresale — auto-stake (NFT gate + accrual)', () => {
  it('does NOT activate auto-stake when buyer holds 0 Pixens', async () => {
    const { presale, alice } = await deployPresale();
    await presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('1') });
    expect(await presale.stakingActivatedAt(alice.address)).to.equal(0);
  });

  it('activates auto-stake on first NFT-held buy + locks buyer tier', async () => {
    const { presale, genesis, alice, deployer } = await deployPresale();
    const nextId = await genesis.nextTokenId();
    const mintPrice = await genesis.priceFor(nextId, 1);
    await genesis.connect(alice).mint(1, { value: mintPrice });
    expect(await genesis.balanceOf(alice.address)).to.equal(1);

    await presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('1') });

    expect(await presale.stakingActivatedAt(alice.address)).to.be.gt(0);
    expect(await presale.buyerTierLocked(alice.address)).to.equal(true);
    expect(await presale.buyerTier(alice.address)).to.equal(0); // Stage 1
    void deployer;
  });

  it('accrues at apyBps × elapsed / 365d / 10000', async () => {
    const { presale, genesis, alice } = await deployPresale();
    const nextId = await genesis.nextTokenId();
    const mintPrice = await genesis.priceFor(nextId, 1);
    await genesis.connect(alice).mint(1, { value: mintPrice });
    await presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('1') });

    const owed = await presale.tokensOwed(alice.address);
    // Jump 1 day forward
    await jumpBy(86400);

    const pending = await presale.pendingStakingRewards(alice.address);
    // Expected: owed × 10000bps × 86400s / 365d / 10000 = owed × 86400 / 365days
    const expected = owed * 86400n / 31_536_000n;
    // Allow ±1% slack for timestamp drift
    expect(pending).to.be.closeTo(expected, expected / 100n);
  });

  it('freezes accrual when NFT is transferred away (balance → 0)', async () => {
    const { presale, genesis, alice, bob } = await deployPresale();
    const nextId = await genesis.nextTokenId();
    const mintPrice = await genesis.priceFor(nextId, 1);
    await genesis.connect(alice).mint(1, { value: mintPrice });
    await presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('1') });

    await jumpBy(60); // 1 min accrual
    const beforeTransfer = await presale.pendingStakingRewards(alice.address);
    expect(beforeTransfer).to.be.gt(0);

    // Transfer NFT away → poke to checkpoint accrual then verify pending freezes
    await presale.pokeStaking(alice.address); // bank the 60s accrual
    const tokenId = await genesis.tokenOfOwnerByIndex(alice.address, 0);
    await genesis.connect(alice).transferFrom(alice.address, bob.address, tokenId);

    const banked = await presale.stakingRewards(alice.address);
    await jumpBy(86400);
    const pending = await presale.pendingStakingRewards(alice.address);
    // Pending should equal banked (no further accrual after NFT sold)
    expect(pending).to.equal(banked);
  });

  it('locks buyer tier at first stake — later-stage buys keep S1 rate', async () => {
    const { presale, genesis, alice } = await deployPresale({ stageDuration: 600 });
    const nextId = await genesis.nextTokenId();
    const mintPrice = await genesis.priceFor(nextId, 1);
    await genesis.connect(alice).mint(1, { value: mintPrice });
    await presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('0.5') });
    expect(await presale.buyerTier(alice.address)).to.equal(0);

    // Advance to stage 2
    await jumpBy(601);
    await presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('0.5') });
    // Tier stays at 0 (S1 = 100% APY)
    expect(await presale.buyerTier(alice.address)).to.equal(0);
    expect(await presale.currentStageId()).to.equal(1);
  });
});

describe('PixensPresale — stage advancement', () => {
  it('auto-advances on time elapsed', async () => {
    const { presale, alice } = await deployPresale({ stageDuration: 600 });
    expect(await presale.currentStageId()).to.equal(0);

    await jumpBy(601);

    // First buy after time passes triggers advance
    await presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('1') });
    expect(await presale.currentStageId()).to.equal(1);
  });

  it('auto-advances on cap fill', async () => {
    const tinyCap = ethers.parseEther('1000');
    const { presale, alice } = await deployPresale({
      caps: [tinyCap, ethers.parseEther('1000'), ethers.parseEther('1000')],
    });

    await presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('1') });
    expect(await presale.currentStageId()).to.equal(1);
  });

  it('rolls unsold tokens forward to next stage cap', async () => {
    const { presale, alice } = await deployPresale({
      caps: [
        ethers.parseEther('1000'),
        ethers.parseEther('500'),
        ethers.parseEther('500'),
      ],
    });

    // Buy a tiny slice in stage 1
    const halfBnbValue = (5n * 10n ** 17n); // 0.5 BNB
    void halfBnbValue;
    // Advance by time without filling — leftover tokens roll
    await jumpBy(601);
    await presale.advanceStage();

    const stage2 = await presale.getStage(1);
    // Stage 2 cap should now be 500 (orig) + 1000 (rolled) = 1500
    expect(stage2.cap).to.equal(ethers.parseEther('1500'));
  });

  it('owner can manually advance stage', async () => {
    const { presale, deployer } = await deployPresale();
    expect(await presale.currentStageId()).to.equal(0);
    await presale.connect(deployer).advanceStage();
    expect(await presale.currentStageId()).to.equal(1);
  });

  it('non-owner cannot advanceStage', async () => {
    const { presale, alice } = await deployPresale();
    await expect(presale.connect(alice).advanceStage()).to.be.reverted;
  });

  it('rejects buy when presale ended', async () => {
    const { presale, alice } = await deployPresale({ stageDuration: 60 });
    // Advance past all 3 stages
    await jumpBy(61);
    await presale.advanceStage();
    await jumpBy(61);
    await presale.advanceStage();
    await jumpBy(61);
    await presale.advanceStage();
    expect(await presale.presaleEnded()).to.equal(true);

    await expect(
      presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('1') })
    ).to.be.revertedWith('Presale ended');
  });
});

describe('PixensPresale — claim flow', () => {
  it('cannot claim before claimsEnabled', async () => {
    const { presale, alice } = await deployPresale();
    await presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('1') });
    await expect(presale.connect(alice).claim()).to.be.revertedWith('Claims not enabled');
  });

  it('cannot enable claims before saleToken set', async () => {
    const { presale } = await deployPresale();
    await expect(presale.enableClaims()).to.be.revertedWith('Sale token not set');
  });

  it('claim() transfers main + staking, resets balances', async () => {
    const { presale, genesis, saleToken, alice, deployer } = await deployPresale();
    const nextId = await genesis.nextTokenId();
    const mintPrice = await genesis.priceFor(nextId, 1);
    await genesis.connect(alice).mint(1, { value: mintPrice });
    await presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('1') });

    await jumpBy(86400); // 1d accrual

    const owed = await presale.tokensOwed(alice.address);
    const pending = await presale.pendingStakingRewards(alice.address);

    // Owner sets saleToken + funds the contract + enables claims
    await presale.connect(deployer).setSaleToken(await saleToken.getAddress());
    await saleToken.mint(await presale.getAddress(), owed * 10n);
    await presale.connect(deployer).enableClaims();

    const beforeBal = await saleToken.balanceOf(alice.address);
    await presale.connect(alice).claim();
    const afterBal = await saleToken.balanceOf(alice.address);

    const transferred = afterBal - beforeBal;
    // Transferred should equal main + staking (within accrual rounding)
    expect(transferred).to.be.gte(owed + pending - 100n);
    expect(transferred).to.be.lte(owed + pending + (owed / 1000n)); // small tolerance for the extra second elapsed during _accrue

    expect(await presale.tokensOwed(alice.address)).to.equal(0);
    expect(await presale.stakingRewards(alice.address)).to.equal(0);
  });

  // Note: claimReferral() is now BNB payout (covered in
  // "PixensPresale — referral commission (BNB payout)" describe block).
  // The original token-payout test was retired with the BNB switch.
});

describe('PixensPresale — admin + access control', () => {
  it('non-owner cannot setSaleToken / enableClaims / pause / withdrawBNB / setOracle', async () => {
    const { presale, saleToken, alice } = await deployPresale();
    await expect(presale.connect(alice).setSaleToken(await saleToken.getAddress())).to.be.reverted;
    await expect(presale.connect(alice).enableClaims()).to.be.reverted;
    await expect(presale.connect(alice).pause()).to.be.reverted;
    await expect(presale.connect(alice).withdrawBNB(alice.address, 0)).to.be.reverted;
    await expect(presale.connect(alice).setOracle(alice.address)).to.be.reverted;
  });

  it('paused contract blocks buy + claim', async () => {
    const { presale, alice, deployer } = await deployPresale();
    await presale.connect(deployer).pause();
    await expect(
      presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('1') })
    ).to.be.reverted;
    await presale.connect(deployer).unpause();
    await presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('1') });
    expect(await presale.tokensOwed(alice.address)).to.be.gt(0);
  });

  it('owner withdraws BNB raised', async () => {
    const { presale, alice, deployer } = await deployPresale();
    await presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('1') });
    expect(await ethers.provider.getBalance(await presale.getAddress())).to.equal(ethers.parseEther('1'));

    const beforeBal = await ethers.provider.getBalance(deployer.address);
    const tx = await presale.connect(deployer).withdrawBNB(deployer.address, ethers.parseEther('1'));
    const r = await tx.wait();
    const gas = r!.gasUsed * r!.gasPrice;
    const afterBal = await ethers.provider.getBalance(deployer.address);
    expect(afterBal - beforeBal).to.equal(ethers.parseEther('1') - gas);
  });
});

describe('PixensPresale — oracle staleness + bad answer', () => {
  it('rejects buy when oracle is stale (> 1h)', async () => {
    const { presale, oracle, alice } = await deployPresale();
    // Force updatedAt to 2 hours ago
    const now = (await ethers.provider.getBlock('latest'))!.timestamp;
    await oracle.setUpdatedAt(now - 7200);
    await expect(
      presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('1') })
    ).to.be.revertedWith('Stale oracle');
  });

  it('rejects buy when oracle answer is zero or negative', async () => {
    const { presale, oracle, alice } = await deployPresale();
    await oracle.setAnswer(0);
    await expect(
      presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('1') })
    ).to.be.revertedWith('Bad oracle answer');
    await oracle.setAnswer(-1);
    await expect(
      presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('1') })
    ).to.be.revertedWith('Bad oracle answer');
  });

  it('owner can swap oracle to a fresh one', async () => {
    const { presale, alice, deployer } = await deployPresale();
    const Oracle = await ethers.getContractFactory('MockChainlinkAggregator');
    const newOracle = await Oracle.deploy(45_000_000_000n);
    await newOracle.waitForDeployment();
    await presale.connect(deployer).setOracle(await newOracle.getAddress());
    expect(await presale.oracle()).to.equal(await newOracle.getAddress());

    // Buy with new $450 price → fewer tokens
    await presale.connect(alice).buy(ethers.ZeroAddress, { value: ethers.parseEther('1') });
    const owed = await presale.tokensOwed(alice.address);
    expect(Number(ethers.formatEther(owed))).to.be.closeTo(25000, 1);
  });
});

// Surface USD encoding helper isn't dead — used inline only.
void USD;
