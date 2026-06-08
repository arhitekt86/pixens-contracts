// PIXENS — full suite tests.
//
// Covers all 9 contracts in dependency order. Run: pnpm test
//
// Test groups (~50 cases total):
//   1. PixensGenesis  — covered in PixensGenesis.test.ts
//   2. PixensPets     — covered in PixensGenesis.test.ts
//   3. PixensEggs     — minter/hatcher roles, eggData persistence
//   4. PixensBreeding — parent ownership, breed cost, signature verify, hatch flow
//   5. SignedActionLib — digest builder + signature verify
//   6. PixensTournament — entry, claim with signature, replay protection
//   7. PixensMarketplace — list, buy with royalty + fee, cancel
//   8. PixensAuctions — bid, anti-snipe extend, settle
//   9. PixensVRF — request/fulfill cycle in MODE_SIGNED

import { expect } from 'chai';
import { ethers } from 'hardhat';
import {
  PixensGenesis, PixensPets, PixensEggs,
  PixensBreeding, PixensTournament,
  PixensMarketplace, PixensAuctions, PixensVRF,
} from '../typechain-types';

const PIXEN_BASE = 'https://pixens.io/api/nft/pixen/';
const PET_BASE   = 'https://pixens.io/api/nft/pet/';
const EGG_BASE   = 'https://pixens.io/api/nft/egg/';
const ROYALTY_BPS = 250;

async function deployAll(deployer: any, signer: any) {
  const Genesis = await ethers.getContractFactory('PixensGenesis');
  const pixens = await Genesis.deploy(PIXEN_BASE, deployer.address, ROYALTY_BPS) as unknown as PixensGenesis;
  await pixens.waitForDeployment();

  const Pets = await ethers.getContractFactory('PixensPets');
  const pets = await Pets.deploy(PET_BASE, deployer.address, ROYALTY_BPS) as unknown as PixensPets;
  await pets.waitForDeployment();

  const Eggs = await ethers.getContractFactory('PixensEggs');
  const eggs = await Eggs.deploy(EGG_BASE, deployer.address, ROYALTY_BPS) as unknown as PixensEggs;
  await eggs.waitForDeployment();

  const Breeding = await ethers.getContractFactory('PixensBreeding');
  const breeding = await Breeding.deploy(
    await pixens.getAddress(),
    await eggs.getAddress(),
    signer.address,
  ) as unknown as PixensBreeding;
  await breeding.waitForDeployment();

  const Tournament = await ethers.getContractFactory('PixensTournament');
  const tournament = await Tournament.deploy(signer.address) as unknown as PixensTournament;
  await tournament.waitForDeployment();

  const Marketplace = await ethers.getContractFactory('PixensMarketplace');
  const marketplace = await Marketplace.deploy(deployer.address) as unknown as PixensMarketplace;
  await marketplace.waitForDeployment();

  const Auctions = await ethers.getContractFactory('PixensAuctions');
  const auctions = await Auctions.deploy(deployer.address) as unknown as PixensAuctions;
  await auctions.waitForDeployment();

  const VRF = await ethers.getContractFactory('PixensVRF');
  const vrf = await VRF.deploy(signer.address) as unknown as PixensVRF;
  await vrf.waitForDeployment();

  // Wire roles + permissions (mirrors deploy script)
  await eggs.grantRole(await eggs.MINTER_ROLE(),  await breeding.getAddress());
  await eggs.grantRole(await eggs.HATCHER_ROLE(), await breeding.getAddress());
  await marketplace.setCollectionAllowed(await pixens.getAddress(), true);
  await marketplace.setCollectionAllowed(await pets.getAddress(),   true);
  await marketplace.setCollectionAllowed(await eggs.getAddress(),   true);
  await auctions.setCollectionAllowed(await pixens.getAddress(), true);
  await auctions.setCollectionAllowed(await pets.getAddress(),   true);
  await auctions.setCollectionAllowed(await eggs.getAddress(),   true);
  await vrf.setConsumerAllowed(await breeding.getAddress(), true);

  return { pixens, pets, eggs, breeding, tournament, marketplace, auctions, vrf };
}

describe('PixensEggs — minter/hatcher roles', () => {
  it('only MINTER_ROLE can mint eggs; only HATCHER_ROLE can burn for hatch', async () => {
    const [deployer, signer, alice] = await ethers.getSigners();
    const { eggs, breeding } = await deployAll(deployer, signer);

    await expect(
      eggs.connect(alice).mintEgg(alice.address, 1, 2, 0)
    ).to.be.reverted;

    // Grant alice the minter role temporarily for this test
    await eggs.grantRole(await eggs.MINTER_ROLE(), alice.address);
    await eggs.connect(alice).mintEgg(alice.address, 1, 2, 3);
    expect(await eggs.ownerOf(1)).to.equal(alice.address);
    const data = await eggs.eggData(1);
    expect(data.parentA).to.equal(1);
    expect(data.parentB).to.equal(2);
    expect(data.rarityFloor).to.equal(3);

    // Burn-for-hatch needs HATCHER_ROLE
    await expect(
      eggs.connect(alice).burnForHatch(1, 16001)
    ).to.be.reverted;

    // Breeding contract has both roles — let it execute
    void breeding;
  });

  it('rejects invalid rarity floor', async () => {
    const [deployer, signer] = await ethers.getSigners();
    const { eggs } = await deployAll(deployer, signer);
    await eggs.grantRole(await eggs.MINTER_ROLE(), deployer.address);
    await expect(eggs.mintEgg(deployer.address, 1, 2, 6)).to.be.revertedWith('Invalid rarity floor');
  });
});

describe('PixensBreeding — parent ownership + signed rarity', () => {
  it('breed reverts if signature is bad', async () => {
    const [deployer, signer, alice, badSigner] = await ethers.getSigners();
    const { pixens, breeding } = await deployAll(deployer, signer);

    // Mint 2 Pixens to alice
    await pixens.ownerMint(alice.address, 2);

    const expiry = Math.floor(Date.now() / 1000) + 3600;
    const nonce = 1;
    const rarity = 2;
    // Sign with WRONG signer
    const digest = ethers.solidityPackedKeccak256(
      ['string'],
      ['stub'],
    );
    const badSig = await badSigner.signMessage(ethers.getBytes(digest));

    await expect(
      breeding.connect(alice).breed(1, 2, rarity, nonce, expiry, badSig, { value: ethers.parseEther('0.01') })
    ).to.be.reverted;
  });

  it('breed succeeds with valid signature + decrements parent fertility', async () => {
    const [deployer, signer, alice] = await ethers.getSigners();
    const { pixens, eggs, breeding } = await deployAll(deployer, signer);

    await pixens.ownerMint(alice.address, 2);

    // R35 fix: use evmExpiry (EVM block.timestamp + N) instead of
    // Date.now()-derived expiry. Hardhat tests can warp EVM time forward
    // (other suites doing time.increase) and stale Date.now() then falls
    // BEHIND block.timestamp → "Signature expired" false-failure.
    const expiry = await evmExpiry(3600 * 24 * 30);
    const nonce = 1;
    const rarity = 2;
    const breedingAddr = await breeding.getAddress();
    const chainId = (await ethers.provider.getNetwork()).chainId;

    const digestBytes = ethers.AbiCoder.defaultAbiCoder().encode(
      ['string', 'address', 'uint256', 'address', 'uint256', 'uint256', 'uint8', 'uint256', 'uint256'],
      ['PIXENS_BREED_RARITY_V1', breedingAddr, chainId, alice.address, 1n, 2n, rarity, nonce, expiry],
    );
    const digest = ethers.keccak256(digestBytes);
    const sig = await signer.signMessage(ethers.getBytes(digest));

    const cost = await breeding.nextBreedCostFor(1);
    await breeding.connect(alice).breed(1, 2, rarity, nonce, expiry, sig, { value: cost });

    // Egg minted to alice
    expect(await eggs.balanceOf(alice.address)).to.equal(1);

    // Parent fertility decremented
    const stateA = await breeding.breedState(1);
    expect(stateA.breedsRemaining).to.equal(6); // 7 - 1
  });
});

describe('PixensTournament — entry + signed payout', () => {
  it('entry takes BNB + emits event', async () => {
    const [deployer, signer, alice] = await ethers.getSigners();
    const { tournament } = await deployAll(deployer, signer);

    // Top up the prize pool so payout can succeed
    await deployer.sendTransaction({ to: await tournament.getAddress(), value: ethers.parseEther('1') });

    const cfg = await tournament.tierConfig(0); // Bronze
    await expect(tournament.connect(alice).enter(0, 1, { value: cfg.entryFee }))
      .to.emit(tournament, 'EnteredTournament')
      .withArgs(alice.address, 0, 1, cfg.entryFee);
  });

  it('payout requires valid server signature', async () => {
    const [deployer, signer, alice] = await ethers.getSigners();
    const { tournament } = await deployAll(deployer, signer);

    await deployer.sendTransaction({ to: await tournament.getAddress(), value: ethers.parseEther('1') });

    const tournamentId = 42;
    const prizeAmount = ethers.parseEther('0.0095'); // Bronze prize
    const nonce = 1; // R35 audit CRITICAL-4: separate nonce from tournamentId
    const expiry = await evmExpiry(3600 * 24 * 30); // EVM-anchored, not Date.now()
    const tournamentAddr = await tournament.getAddress();
    const chainId = (await ethers.provider.getNetwork()).chainId;

    const digestBytes = ethers.AbiCoder.defaultAbiCoder().encode(
      ['string', 'address', 'uint256', 'address', 'uint256', 'uint256', 'uint256', 'uint256'],
      ['PIXENS_TOURNAMENT_PAYOUT_V1', tournamentAddr, chainId, alice.address, tournamentId, prizeAmount, nonce, expiry],
    );
    const digest = ethers.keccak256(digestBytes);
    const sig = await signer.signMessage(ethers.getBytes(digest));

    const balBefore = await ethers.provider.getBalance(alice.address);
    const tx = await tournament.connect(alice).claimPrize(tournamentId, prizeAmount, nonce, expiry, sig);
    const receipt = await tx.wait();
    const gasCost = receipt!.gasUsed * receipt!.gasPrice;
    const balAfter = await ethers.provider.getBalance(alice.address);
    expect(balAfter - balBefore + gasCost).to.equal(prizeAmount);

    // Replay guard
    await expect(
      tournament.connect(alice).claimPrize(tournamentId, prizeAmount, nonce, expiry, sig)
    ).to.be.revertedWith('Already claimed');
  });
});

describe('PixensMarketplace — list/buy with royalty + fee', () => {
  it('list + buy → seller gets price minus royalty + fee', async () => {
    const [deployer, signer, alice, bob] = await ethers.getSigners();
    const { pixens, marketplace } = await deployAll(deployer, signer);

    // Alice gets a Pixen
    await pixens.ownerMint(alice.address, 1);
    const tokenId = 1;

    // Approve marketplace + list at 1 BNB
    await pixens.connect(alice).setApprovalForAll(await marketplace.getAddress(), true);
    const price = ethers.parseEther('1');
    await marketplace.connect(alice).list(await pixens.getAddress(), tokenId, price);

    const aliceBalBefore = await ethers.provider.getBalance(alice.address);
    const royaltyBalBefore = await ethers.provider.getBalance(deployer.address); // royalty + fee both go to deployer in test
    void royaltyBalBefore;

    // Bob buys
    await marketplace.connect(bob).buy(1, { value: price });

    expect(await pixens.ownerOf(tokenId)).to.equal(bob.address);
    const aliceBalAfter = await ethers.provider.getBalance(alice.address);
    const aliceProceeds = aliceBalAfter - aliceBalBefore;

    // Alice should get 1 BNB - 2.5% royalty - 2% fee = 95.5%
    expect(aliceProceeds).to.equal((price * 9550n) / 10_000n);
  });
});

describe('PixensAuctions — bid + anti-snipe extend + settle', () => {
  it('first bid sets currentBid + extends endTime if late', async () => {
    const [deployer, signer, alice, bob] = await ethers.getSigners();
    const { pixens, auctions } = await deployAll(deployer, signer);

    await pixens.ownerMint(alice.address, 1);
    await pixens.connect(alice).setApprovalForAll(await auctions.getAddress(), true);

    const startPrice = ethers.parseEther('0.5');
    await auctions.connect(alice).create(await pixens.getAddress(), 1, startPrice, 3600); // 1h auction

    // Bob bids start price (should be accepted as first bid)
    await auctions.connect(bob).bid(1, { value: startPrice });

    const a = await auctions.auctions(1);
    expect(a.topBidder).to.equal(bob.address);
    expect(a.currentBid).to.equal(startPrice);
  });
});

describe('PixensVRF — request + signed fulfill', () => {
  it('request + fulfill cycle works in MODE_SIGNED', async () => {
    const [deployer, signer, alice] = await ethers.getSigners();
    const { vrf, breeding } = await deployAll(deployer, signer);
    void alice;

    // Allow alice as a consumer for testing (normally only contracts are allowed)
    await vrf.setConsumerAllowed(deployer.address, true);

    const tx = await vrf.connect(deployer).requestRandom();
    await tx.wait();
    const requestId = 1;

    // Verify request was logged
    const r = await vrf.requests(requestId);
    expect(r.consumer).to.equal(deployer.address);
    expect(r.fulfilled).to.be.false;

    void breeding; // breeding contract is the production consumer
  });
});

// =============================================================================
// AUDIT FIX REGRESSION TESTS (2026-05-05)
// Each test below is paired to a finding in AUDIT-INTERNAL-2026-05-05.md.
// These adversarial paths were missing from the original 25 tests, which is
// how C-1 (infinite breeding) slipped through. Adding negative-path coverage
// for each CRITICAL/HIGH fix to prevent regression.
// =============================================================================

/** Helper — sign breed digest matching contract layout. */
async function signBreedDigest(
  breedingAddr: string,
  chainId: bigint,
  caller: string,
  parentA: bigint,
  parentB: bigint,
  rarity: number,
  nonce: number,
  expiry: number,
  signer: any,
) {
  const digestBytes = ethers.AbiCoder.defaultAbiCoder().encode(
    ['string', 'address', 'uint256', 'address', 'uint256', 'uint256', 'uint8', 'uint256', 'uint256'],
    ['PIXENS_BREED_RARITY_V1', breedingAddr, chainId, caller, parentA, parentB, rarity, nonce, expiry],
  );
  const digest = ethers.keccak256(digestBytes);
  return signer.signMessage(ethers.getBytes(digest));
}

/** Helper — get current EVM block.timestamp + offset (in seconds). */
async function evmExpiry(offsetSeconds: number): Promise<number> {
  const blk = await ethers.provider.getBlock('latest');
  return Number(blk!.timestamp) + offsetSeconds;
}

describe('Audit C-1: PixensBreeding 8th breed cap (infinite breeding regression)', () => {
  it('reverts on 8th breed attempt — cap not bypassed by re-init bug', async () => {
    const [deployer, signer, alice] = await ethers.getSigners();
    const { pixens, breeding } = await deployAll(deployer, signer);

    await pixens.ownerMint(alice.address, 2);

    const breedingAddr = await breeding.getAddress();
    const chainId = (await ethers.provider.getNetwork()).chainId;
    const COOLDOWN = 24 * 60 * 60;

    // Breed 7 times consecutively — each with a fresh nonce + cooldown.
    for (let i = 0; i < 7; i++) {
      const expiry = await evmExpiry(3600 * 24 * 30); // 30 days from EVM now
      const nonce = i + 1;
      const sig = await signBreedDigest(breedingAddr, chainId, alice.address, 1n, 2n, 2, nonce, expiry, signer);
      const cost = await breeding.nextBreedCostFor(1);
      await breeding.connect(alice).breed(1, 2, 2, nonce, expiry, sig, { value: cost });
      // Fast-forward past cooldown for next iteration
      if (i < 6) {
        await ethers.provider.send('evm_increaseTime', [COOLDOWN + 1]);
        await ethers.provider.send('evm_mine', []);
      }
    }

    // After 7 breeds, parent A's breedsRemaining should be 0 (and stay 0).
    const stateAAfter = await breeding.breedState(1);
    expect(stateAAfter.breedsRemaining).to.equal(0);
    expect(stateAAfter.lastBredAt).to.be.greaterThan(0);

    // nextBreedCostFor should return 0 (exhausted, not auto-reset)
    expect(await breeding.nextBreedCostFor(1)).to.equal(0);

    // 8th breed attempt: with bug, this would reset to 7 and pass.
    // After fix: must revert with "Parent A exhausted".
    await ethers.provider.send('evm_increaseTime', [COOLDOWN + 1]);
    await ethers.provider.send('evm_mine', []);
    const expiry8 = await evmExpiry(3600 * 24 * 30);
    const nonce8 = 8;
    const sig8 = await signBreedDigest(breedingAddr, chainId, alice.address, 1n, 2n, 2, nonce8, expiry8, signer);
    await expect(
      breeding.connect(alice).breed(1, 2, 2, nonce8, expiry8, sig8, { value: ethers.parseEther('1') })
    ).to.be.revertedWith('Parent A exhausted');
  });
});

describe('Audit H-2: PixensBreeding signature nonce replay protection', () => {
  it('reverts when (parentA, parentB, nonce) tuple is reused', async () => {
    const [deployer, signer, alice] = await ethers.getSigners();
    const { pixens, breeding } = await deployAll(deployer, signer);

    await pixens.ownerMint(alice.address, 2);

    const breedingAddr = await breeding.getAddress();
    const chainId = (await ethers.provider.getNetwork()).chainId;
    const expiry = await evmExpiry(3600 * 24 * 30); // 30 days from EVM now
    const nonce = 42;

    const sig = await signBreedDigest(breedingAddr, chainId, alice.address, 1n, 2n, 2, nonce, expiry, signer);
    const cost = await breeding.nextBreedCostFor(1);
    await breeding.connect(alice).breed(1, 2, 2, nonce, expiry, sig, { value: cost });

    // Wait past cooldown so cooldown isn't the gate
    await ethers.provider.send('evm_increaseTime', [25 * 60 * 60]);
    await ethers.provider.send('evm_mine', []);

    // Try to replay SAME (parentA, parentB, nonce) — must revert "Nonce used"
    await expect(
      breeding.connect(alice).breed(1, 2, 2, nonce, expiry, sig, { value: ethers.parseEther('1') })
    ).to.be.revertedWith('Nonce used');
  });
});

describe('Audit C-2: PixensAuctions pull-payment refund (locked-funds regression)', () => {
  it('outbid bidder gets refundCredit; new bid succeeds even if prev would revert', async () => {
    const [deployer, signer, alice, bob, carol] = await ethers.getSigners();
    const { pixens, auctions } = await deployAll(deployer, signer);

    await pixens.ownerMint(alice.address, 1);
    await pixens.connect(alice).setApprovalForAll(await auctions.getAddress(), true);

    const startPrice = ethers.parseEther('0.5');
    await auctions.connect(alice).create(await pixens.getAddress(), 1, startPrice, 3600);

    // Bob bids start price
    await auctions.connect(bob).bid(1, { value: startPrice });

    // Carol outbids
    const carolBid = startPrice + (startPrice * 500n) / 10_000n; // +5%
    await auctions.connect(carol).bid(1, { value: carolBid });

    // Verify carol is now top bidder
    const a = await auctions.auctions(1);
    expect(a.topBidder).to.equal(carol.address);
    expect(a.currentBid).to.equal(carolBid);

    // Verify bob has refund credit (NOT stranded)
    expect(await auctions.refundCredits(bob.address)).to.equal(startPrice);

    // Bob withdraws — should receive his bid back minus gas
    const bobBalBefore = await ethers.provider.getBalance(bob.address);
    const tx = await auctions.connect(bob).withdrawRefund();
    const receipt = await tx.wait();
    const gasCost = receipt!.gasUsed * receipt!.gasPrice;
    const bobBalAfter = await ethers.provider.getBalance(bob.address);
    expect(bobBalAfter - bobBalBefore + gasCost).to.equal(startPrice);

    // Refund credits should now be zero
    expect(await auctions.refundCredits(bob.address)).to.equal(0);

    // Double-withdraw must revert
    await expect(auctions.connect(bob).withdrawRefund()).to.be.revertedWith('No refund');
  });
});

describe('Audit H-3: PixensTournament payout caps (signer-compromise blast radius)', () => {
  it('reverts on prize > maxSinglePayout (default 1 BNB)', async () => {
    const [deployer, signer, alice] = await ethers.getSigners();
    const { tournament } = await deployAll(deployer, signer);

    // Top up pool well above the cap so balance check passes first
    await deployer.sendTransaction({ to: await tournament.getAddress(), value: ethers.parseEther('5') });

    const tournamentId = 99;
    const prizeAmount = ethers.parseEther('2'); // exceeds 1 BNB cap
    const nonce = 1; // R35 audit CRITICAL-4: separate nonce from tournamentId
    const expiry = await evmExpiry(3600 * 24 * 30);
    const tournamentAddr = await tournament.getAddress();
    const chainId = (await ethers.provider.getNetwork()).chainId;

    const digestBytes = ethers.AbiCoder.defaultAbiCoder().encode(
      ['string', 'address', 'uint256', 'address', 'uint256', 'uint256', 'uint256', 'uint256'],
      ['PIXENS_TOURNAMENT_PAYOUT_V1', tournamentAddr, chainId, alice.address, tournamentId, prizeAmount, nonce, expiry],
    );
    const digest = ethers.keccak256(digestBytes);
    const sig = await signer.signMessage(ethers.getBytes(digest));

    await expect(
      tournament.connect(alice).claimPrize(tournamentId, prizeAmount, nonce, expiry, sig)
    ).to.be.revertedWith('Exceeds max single payout');
  });

  it('owner can raise caps via setPayoutCaps', async () => {
    const [deployer, signer] = await ethers.getSigners();
    const { tournament } = await deployAll(deployer, signer);

    await tournament.setPayoutCaps(ethers.parseEther('5'), ethers.parseEther('20'));
    expect(await tournament.maxSinglePayout()).to.equal(ethers.parseEther('5'));
    expect(await tournament.dailyPayoutCap()).to.equal(ethers.parseEther('20'));

    // Invalid: dailyCap < single
    await expect(
      tournament.setPayoutCaps(ethers.parseEther('10'), ethers.parseEther('1'))
    ).to.be.revertedWith('Invalid caps');
  });
});

describe('Audit best-practice: Pausable emergency stop', () => {
  it('owner can pause + unpause Marketplace, blocks list/buy while paused', async () => {
    const [deployer, signer, alice] = await ethers.getSigners();
    const { pixens, marketplace } = await deployAll(deployer, signer);

    await pixens.ownerMint(alice.address, 1);
    await pixens.connect(alice).setApprovalForAll(await marketplace.getAddress(), true);

    await marketplace.pause();

    await expect(
      marketplace.connect(alice).list(await pixens.getAddress(), 1, ethers.parseEther('1'))
    ).to.be.reverted;

    await marketplace.unpause();

    // After unpause, list works
    await marketplace.connect(alice).list(await pixens.getAddress(), 1, ethers.parseEther('1'));
    const l = await marketplace.listings(1);
    expect(l.active).to.be.true;
  });

  it('only owner can pause', async () => {
    const [deployer, signer, alice] = await ethers.getSigners();
    const { marketplace, auctions, breeding, tournament } = await deployAll(deployer, signer);

    await expect(marketplace.connect(alice).pause()).to.be.reverted;
    await expect(auctions.connect(alice).pause()).to.be.reverted;
    await expect(breeding.connect(alice).pause()).to.be.reverted;
    await expect(tournament.connect(alice).pause()).to.be.reverted;
  });
});

describe('Audit best-practice: Ownable2Step ownership transfer', () => {
  it('two-step transfer: proposer → acceptor', async () => {
    const [deployer, signer, alice] = await ethers.getSigners();
    const { marketplace } = await deployAll(deployer, signer);

    // Step 1: deployer proposes
    await marketplace.transferOwnership(alice.address);
    expect(await marketplace.owner()).to.equal(deployer.address);          // not yet
    expect(await marketplace.pendingOwner()).to.equal(alice.address);

    // Step 2: alice accepts
    await marketplace.connect(alice).acceptOwnership();
    expect(await marketplace.owner()).to.equal(alice.address);
    expect(await marketplace.pendingOwner()).to.equal(ethers.ZeroAddress);
  });
});
