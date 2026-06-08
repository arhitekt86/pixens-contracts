// PIXENS — sweep ALL treasury BNB to deployer wallet.
//
// Owner-only `withdraw(to)` / `withdrawBNB(to, amount)` flows across
// every revenue-generating contract:
//   - PixensGenesis   → mint fees (0.05 BNB / Pixen)
//   - PixensPets      → mint fees (0.01 BNB / Pet)
//   - PixensBreeding  → breed cost minus burn
//   - PixensPresale   → BNB from token sale buys (respects totalReferralBnbOwed)
//
// Marketplace + Auctions fees AUTO-route to feeRecipient inside their
// buy/finalize tx — no accumulation, no sweep needed.
// Tournament contract was NOT deployed to mainnet per R35 — skipped.
//
// Run: pnpm hardhat run scripts/sweep-all-treasury.ts --network bscMainnet

import { ethers, network } from 'hardhat';
import * as fs from 'node:fs';
import * as path from 'node:path';

async function main() {
  const [deployer] = await ethers.getSigners();
  const netName = network.name;
  const file = path.join(__dirname, '..', 'deployments', `${netName}.json`);
  if (!fs.existsSync(file)) {
    throw new Error(`No deployments file at ${file} for network "${netName}"`);
  }
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const c = data.contracts as Record<string, string>;

  const balBefore = await ethers.provider.getBalance(deployer.address);
  console.log('Network:', netName, '(chainId', (await ethers.provider.getNetwork()).chainId.toString() + ')');
  console.log('Deployer:', deployer.address);
  console.log('Deployer BNB before:', ethers.formatEther(balBefore));
  console.log('═══════════════════════════════════════════════════════════');

  let totalSwept = 0n;

  // PixensGenesis — withdraw(to)
  if (c.PixensGenesis) {
    const bal = await ethers.provider.getBalance(c.PixensGenesis);
    console.log('Genesis balance:', ethers.formatEther(bal), 'BNB');
    if (bal > 0n) {
      const ct = await ethers.getContractAt('PixensGenesis', c.PixensGenesis);
      const tx = await ct.withdraw(deployer.address);
      const r = await tx.wait();
      console.log(`  ✓ swept · tx ${r!.hash}`);
      totalSwept += bal;
    }
  }

  // PixensPets — withdraw(to)
  if (c.PixensPets) {
    const bal = await ethers.provider.getBalance(c.PixensPets);
    console.log('Pets balance:   ', ethers.formatEther(bal), 'BNB');
    if (bal > 0n) {
      const ct = await ethers.getContractAt('PixensPets', c.PixensPets);
      const tx = await ct.withdraw(deployer.address);
      const r = await tx.wait();
      console.log(`  ✓ swept · tx ${r!.hash}`);
      totalSwept += bal;
    }
  }

  // PixensBreeding — withdraw(to)
  if (c.PixensBreeding) {
    const bal = await ethers.provider.getBalance(c.PixensBreeding);
    console.log('Breeding balance:', ethers.formatEther(bal), 'BNB');
    if (bal > 0n) {
      const ct = await ethers.getContractAt('PixensBreeding', c.PixensBreeding);
      const tx = await ct.withdraw(deployer.address);
      const r = await tx.wait();
      console.log(`  ✓ swept · tx ${r!.hash}`);
      totalSwept += bal;
    }
  }

  // PixensPresale — withdrawBNB(to, amount). Respect referral pool.
  if (c.PixensPresale) {
    const bal = await ethers.provider.getBalance(c.PixensPresale);
    const ct = await ethers.getContractAt('PixensPresale', c.PixensPresale);
    const refOwed = await ct.totalReferralBnbOwed();
    const withdrawable = bal > refOwed ? bal - refOwed : 0n;
    console.log('Presale balance:', ethers.formatEther(bal), 'BNB');
    console.log('  ref pool owed:', ethers.formatEther(refOwed), 'BNB (kept)');
    console.log('  withdrawable: ', ethers.formatEther(withdrawable), 'BNB');
    if (withdrawable > 0n) {
      const tx = await ct.withdrawBNB(deployer.address, withdrawable);
      const r = await tx.wait();
      console.log(`  ✓ swept · tx ${r!.hash}`);
      totalSwept += withdrawable;
    }
  }

  const balAfter = await ethers.provider.getBalance(deployer.address);
  console.log('═══════════════════════════════════════════════════════════');
  console.log('Deployer BNB after: ', ethers.formatEther(balAfter));
  console.log('Total swept:        ', ethers.formatEther(totalSwept), 'BNB');
  console.log('Net deployer delta: ', ethers.formatEther(balAfter - balBefore), 'BNB (minus gas)');
}

main().catch((e) => { console.error(e); process.exit(1); });
