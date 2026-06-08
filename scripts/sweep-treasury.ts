// PIXENS — sweep treasury BNB from Genesis + Pets back to deployer.
//
// Verifies the owner-only withdraw(to) admin function works end-to-end.
// Network-aware: reads deployments/<network.name>.json so the same script
// works for testnet + mainnet.
// Run: pnpm hardhat run scripts/sweep-treasury.ts --network bscMainnet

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
  const genesisAddr = data.contracts.PixensGenesis;
  const petsAddr = data.contracts.PixensPets;

  const genesis = await ethers.getContractAt('PixensGenesis', genesisAddr);
  const pets = await ethers.getContractAt('PixensPets', petsAddr);

  const before = await ethers.provider.getBalance(deployer.address);
  const genBalBefore = await ethers.provider.getBalance(genesisAddr);
  const petBalBefore = await ethers.provider.getBalance(petsAddr);

  console.log('Network:', netName, '(chainId', (await ethers.provider.getNetwork()).chainId.toString() + ')');
  console.log('Deployer:', deployer.address);
  console.log('Deployer balance before:', ethers.formatEther(before), 'BNB');
  console.log('Genesis treasury before:', ethers.formatEther(genBalBefore), 'BNB');
  console.log('Pets treasury before:   ', ethers.formatEther(petBalBefore), 'BNB');
  console.log('───────────────────────────────────────────────────────────');

  if (genBalBefore > 0n) {
    console.log('Sweeping Genesis treasury...');
    const tx1 = await genesis.withdraw(deployer.address);
    const r1 = await tx1.wait();
    console.log(`  ✓ tx ${r1!.hash} (gas ${r1!.gasUsed})`);
  } else {
    console.log('Genesis treasury empty — skip.');
  }

  if (petBalBefore > 0n) {
    console.log('Sweeping Pets treasury...');
    const tx2 = await pets.withdraw(deployer.address);
    const r2 = await tx2.wait();
    console.log(`  ✓ tx ${r2!.hash} (gas ${r2!.gasUsed})`);
  } else {
    console.log('Pets treasury empty — skip.');
  }

  const after = await ethers.provider.getBalance(deployer.address);
  const genBalAfter = await ethers.provider.getBalance(genesisAddr);
  const petBalAfter = await ethers.provider.getBalance(petsAddr);

  console.log('───────────────────────────────────────────────────────────');
  console.log('Deployer balance after:', ethers.formatEther(after), 'BNB');
  console.log('Genesis treasury after:', ethers.formatEther(genBalAfter), 'BNB');
  console.log('Pets treasury after:   ', ethers.formatEther(petBalAfter), 'BNB');
  console.log('Net delta deployer:    ', ethers.formatEther(after - before), 'BNB');
  console.log('Expected delta:        ', ethers.formatEther(genBalBefore + petBalBefore), 'BNB (minus gas)');
}

main().catch((e) => { console.error(e); process.exit(1); });
