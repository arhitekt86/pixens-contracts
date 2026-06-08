// PIXENS — testnet helper: enable presale claims with a mock $PIXENS token.
//
// Steps:
//   1. Deploy MockERC20 (test-only "PIXENS" token, mintable by anyone)
//   2. Mint a generous balance to the deployed PixensPresale contract
//   3. Owner calls setSaleToken + enableClaims on the presale
//
// After this runs, presale buyers can `claim()` and referrers can
// `claimReferral()` directly via the frontend / BscScan.
//
// Usage:
//   pnpm hardhat run scripts/enable-presale-claims.ts --network bscTestnet

import { ethers, network } from 'hardhat';
import * as fs from 'node:fs';
import * as path from 'node:path';

async function main() {
  const [deployer] = await ethers.getSigners();
  const balance = await ethers.provider.getBalance(deployer.address);

  console.log('═══════════════════════════════════════════════════════════');
  console.log(`  PIXENS — enable presale claims → ${network.name}`);
  console.log('═══════════════════════════════════════════════════════════');
  console.log(`Deployer: ${deployer.address}`);
  console.log(`Balance:  ${ethers.formatEther(balance)} BNB`);

  const deployFile = path.join(__dirname, '..', 'deployments', `${network.name}.json`);
  const existing = JSON.parse(fs.readFileSync(deployFile, 'utf8'));
  const presaleAddr = existing.contracts?.PixensPresale?.address;
  if (!presaleAddr) throw new Error('PixensPresale missing — run deploy-presale.ts first.');

  const presale = await ethers.getContractAt('PixensPresale', presaleAddr);

  // Aggregate metrics so we know how much $PIXENS to mint into the contract.
  const totalSold = await presale.totalSold();
  const totalStaking = await presale.totalStakingRewards();
  // Note: referrals are paid in BNB now (not $PIXENS) — no token reserve
  // needed for ref payouts. Token reserve only covers tokensOwed +
  // stakingRewards.
  const required = totalSold + totalStaking;
  // Buffer 50% over the snapshot total to cover staking accruals between
  // now and the time users actually claim.
  const mintAmount = required + (required / 2n) + ethers.parseEther('1000000');

  console.log(`Total sold:           ${ethers.formatEther(totalSold)} $PIXENS`);
  console.log(`Total staking owed:   ${ethers.formatEther(totalStaking)} $PIXENS`);
  console.log(`Total ref owed:       ${ethers.formatEther(await presale.totalReferralBnbOwed())} BNB (separate, paid in BNB)`);
  console.log(`Mint into presale:    ${ethers.formatEther(mintAmount)} $PIXENS (incl. buffer)`);
  console.log('───────────────────────────────────────────────────────────');

  // 1. Deploy MockERC20 if not already deployed for this presale.
  let saleTokenAddr = existing.contracts?.MockPixensERC20?.address as string | undefined;
  if (!saleTokenAddr) {
    console.log('1/3 Deploying MockERC20 (test-only $PIXENS) ...');
    const Token = await ethers.getContractFactory('MockERC20');
    const token = await Token.deploy('PIXENS Test Token', 'PIXENS');
    await token.waitForDeployment();
    saleTokenAddr = await token.getAddress();
    console.log(`   ✓ ${saleTokenAddr}`);
    existing.contracts.MockPixensERC20 = {
      address: saleTokenAddr,
      args: ['PIXENS Test Token', 'PIXENS'],
      deployedAt: new Date().toISOString(),
      note: 'Test ERC-20 stand-in for the real $PIXENS token (mainnet uses a fresh deploy).',
    };
  } else {
    console.log(`1/3 MockERC20 already deployed: ${saleTokenAddr}`);
  }

  const saleToken = await ethers.getContractAt('MockERC20', saleTokenAddr);

  // 2. Mint into presale.
  console.log('2/3 Minting tokens into presale ...');
  const presaleBalance = await saleToken.balanceOf(presaleAddr);
  if (presaleBalance < mintAmount) {
    const tx = await saleToken.mint(presaleAddr, mintAmount - presaleBalance);
    await tx.wait();
    console.log(`   ✓ minted ${ethers.formatEther(mintAmount - presaleBalance)} → presale`);
  } else {
    console.log(`   ✓ presale already has ${ethers.formatEther(presaleBalance)} (>= required)`);
  }

  // 3. Owner: setSaleToken + enableClaims.
  console.log('3/3 setSaleToken + enableClaims ...');
  const currentSaleToken = await presale.saleToken();
  if (currentSaleToken.toLowerCase() !== saleTokenAddr.toLowerCase()) {
    const tx1 = await presale.setSaleToken(saleTokenAddr);
    await tx1.wait();
    console.log(`   ✓ saleToken set: ${saleTokenAddr}`);
  } else {
    console.log(`   ✓ saleToken already set`);
  }

  const claimsAlready = await presale.claimsEnabled();
  if (!claimsAlready) {
    const tx2 = await presale.enableClaims();
    await tx2.wait();
    console.log('   ✓ claimsEnabled = true');
  } else {
    console.log('   ✓ claims already enabled');
  }

  // Persist.
  fs.writeFileSync(deployFile, JSON.stringify(existing, null, 2) + '\n');
  console.log(`Updated ${deployFile}`);

  console.log('───────────────────────────────────────────────────────────');
  console.log('Claim flow OPEN. Frontend BuyWidget post-presale state will');
  console.log('show "▸ CLAIM <N> $PIXENS" + ReferralBlock will show CLAIM REFERRAL.');
  console.log('═══════════════════════════════════════════════════════════');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
