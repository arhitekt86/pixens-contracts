// Lower mint prices to testnet-friendly values so faucet drips
// (~0.3 tBNB) cover dozens of mints instead of just 6.
//
// Mainnet prices stay untouched — we'll re-set higher values before
// mainnet deploy. Owner-only calls; uses deployer wallet from .env.
//
// Run: pnpm hardhat run scripts/setTestnetPrices.ts --network bscTestnet

import { ethers, network } from 'hardhat';
import * as fs from 'node:fs';
import * as path from 'node:path';

// Minimum testnet prices — gas dominates at this scale.
// 0.3 tBNB faucet drip = 3000+ Genesis mints. Plenty for full QA.
const TESTNET_PRICES = {
  pixenGenesis:  ethers.parseEther('0.0001'),
  pixenOrigin:   ethers.parseEther('0.00005'),
  pixenStandard: ethers.parseEther('0.00001'),
  pet:           ethers.parseEther('0.00001'),
};

async function main() {
  if (network.name !== 'bscTestnet') {
    throw new Error(`This script is testnet-only. Got: ${network.name}`);
  }

  const [signer] = await ethers.getSigners();
  console.log(`Signer:  ${signer.address}`);
  console.log(`Network: ${network.name}\n`);

  // Load deployed addresses
  const depPath = path.join(__dirname, '..', 'deployments', `${network.name}.json`);
  const deployment = JSON.parse(fs.readFileSync(depPath, 'utf8'));
  const genesisAddr = deployment.contracts.PixensGenesis.address;
  const petsAddr    = deployment.contracts.PixensPets.address;

  // === PixensGenesis.setPrices(genesis, origin, standard) ===
  console.log(`→ PixensGenesis @ ${genesisAddr}`);
  const genesis = await ethers.getContractAt('PixensGenesis', genesisAddr, signer);
  const oldGen = await genesis.genesisPrice();
  const oldOri = await genesis.originPrice();
  const oldStd = await genesis.standardPrice();
  console.log(`  current: ${ethers.formatEther(oldGen)} / ${ethers.formatEther(oldOri)} / ${ethers.formatEther(oldStd)} BNB`);
  console.log(`  setting: ${ethers.formatEther(TESTNET_PRICES.pixenGenesis)} / ${ethers.formatEther(TESTNET_PRICES.pixenOrigin)} / ${ethers.formatEther(TESTNET_PRICES.pixenStandard)} BNB`);
  const tx1 = await genesis.setPrices(
    TESTNET_PRICES.pixenGenesis,
    TESTNET_PRICES.pixenOrigin,
    TESTNET_PRICES.pixenStandard,
  );
  console.log(`  tx: ${tx1.hash}`);
  await tx1.wait();
  console.log(`  ✓ confirmed\n`);

  // === PixensPets.setMintPrice(price) ===
  console.log(`→ PixensPets @ ${petsAddr}`);
  const pets = await ethers.getContractAt('PixensPets', petsAddr, signer);
  const oldPet = await pets.mintPrice();
  console.log(`  current: ${ethers.formatEther(oldPet)} BNB`);
  console.log(`  setting: ${ethers.formatEther(TESTNET_PRICES.pet)} BNB`);
  const tx2 = await pets.setMintPrice(TESTNET_PRICES.pet);
  console.log(`  tx: ${tx2.hash}`);
  await tx2.wait();
  console.log(`  ✓ confirmed\n`);

  // === Verify ===
  const newGen = await genesis.genesisPrice();
  const newOri = await genesis.originPrice();
  const newStd = await genesis.standardPrice();
  const newPet = await pets.mintPrice();
  console.log('═══ TESTNET PRICES SET ═══');
  console.log(`  Pixen Genesis:  ${ethers.formatEther(newGen)} BNB`);
  console.log(`  Pixen Origin:   ${ethers.formatEther(newOri)} BNB`);
  console.log(`  Pixen Standard: ${ethers.formatEther(newStd)} BNB`);
  console.log(`  Pet:            ${ethers.formatEther(newPet)} BNB`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
