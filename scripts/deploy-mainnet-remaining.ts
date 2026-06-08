// PIXENS — mainnet day 1 phase 2: Eggs + Breeding + Marketplace + Auctions.
//
// Picks up where deploy-mainnet-minimal.ts left off (Genesis + Pets already
// live on chain 56). Tournament + VRF + Presale stay off mainnet for now
// per Grega R35 decision:
//   - Tournament UI is locked/SOON
//   - VRF has zero active consumers (Breeding uses server-signed digests)
//   - Presale needs strategic launch timing — deploy separately
//
// Run: pnpm hardhat run scripts/deploy-mainnet-remaining.ts --network bscMainnet
//
// Wiring done post-deploy:
//   - PixensEggs.MINTER_ROLE → PixensBreeding (mint eggs on breed)
//   - PixensEggs.HATCHER_ROLE → PixensBreeding (burn eggs on hatch)
//   - PixensGenesis.setHatcher(Breeding) (so Breeding can call hatchMint)
//   - PixensMarketplace.allowedCollection × 3 (Genesis, Pets, Eggs)
//   - PixensAuctions.allowedCollection × 3 (Genesis, Pets, Eggs)

import { ethers, network } from 'hardhat';
import * as fs from 'node:fs';
import * as path from 'node:path';

async function main() {
  const [deployer] = await ethers.getSigners();
  const balance = await ethers.provider.getBalance(deployer.address);

  console.log('═══════════════════════════════════════════════════════════');
  console.log(`  PIXENS MAINNET PHASE 2 — Eggs + Breeding + Market + Auctions`);
  console.log('═══════════════════════════════════════════════════════════');
  console.log(`Network:     ${network.name} (chain ${network.config.chainId})`);
  console.log(`Deployer:    ${deployer.address}`);
  console.log(`Balance:     ${ethers.formatEther(balance)} BNB`);

  if (network.name !== 'bscMainnet') {
    throw new Error('REFUSING: mainnet-only script.');
  }
  if (balance < ethers.parseEther('0.02')) {
    throw new Error(`Insufficient BNB. Need ≥0.02 BNB. Have ${ethers.formatEther(balance)}.`);
  }

  // === Load Phase 1 addresses ===
  const file = path.join(__dirname, '..', 'deployments', 'bscMainnet.json');
  if (!fs.existsSync(file)) {
    throw new Error('bscMainnet.json missing — run deploy-mainnet-minimal.ts first.');
  }
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const genesisAddr = data.contracts?.PixensGenesis;
  const petsAddr = data.contracts?.PixensPets;
  if (!genesisAddr || !petsAddr) {
    throw new Error('PixensGenesis / PixensPets missing from bscMainnet.json. Run minimal deploy first.');
  }
  console.log(`Genesis: ${genesisAddr} (phase 1)`);
  console.log(`Pets:    ${petsAddr} (phase 1)`);

  const eggBaseURI = process.env.EGG_BASE_URI ?? 'https://pixens.io/api/nft/egg/';
  const royaltyRecipient = process.env.CREATOR_MULTISIG ?? deployer.address;
  const feeRecipient = process.env.OPS_MULTISIG ?? deployer.address;
  const trustedSigner = process.env.TRUSTED_SIGNER ?? deployer.address;
  const royaltyBps = 250;

  console.log(`Egg baseURI:              ${eggBaseURI}`);
  console.log(`Royalty recipient:        ${royaltyRecipient}`);
  console.log(`Marketplace/Auction fee:  ${feeRecipient}`);
  console.log(`Breeding trusted signer:  ${trustedSigner}`);
  console.log('───────────────────────────────────────────────────────────');

  // === 1. PixensEggs ===
  console.log('1/4 Deploying PixensEggs...');
  const Eggs = await ethers.getContractFactory('PixensEggs');
  const eggs = await Eggs.deploy(eggBaseURI, royaltyRecipient, royaltyBps);
  await eggs.waitForDeployment();
  const eggsAddr = await eggs.getAddress();
  console.log(`   ✓ ${eggsAddr}`);

  // === 2. PixensBreeding (needs Genesis + Eggs) ===
  console.log('2/4 Deploying PixensBreeding...');
  const Breeding = await ethers.getContractFactory('PixensBreeding');
  const breeding = await Breeding.deploy(genesisAddr, eggsAddr, trustedSigner);
  await breeding.waitForDeployment();
  const breedingAddr = await breeding.getAddress();
  console.log(`   ✓ ${breedingAddr}`);

  // === 3. PixensMarketplace ===
  console.log('3/4 Deploying PixensMarketplace...');
  const Marketplace = await ethers.getContractFactory('PixensMarketplace');
  const marketplace = await Marketplace.deploy(feeRecipient);
  await marketplace.waitForDeployment();
  const marketplaceAddr = await marketplace.getAddress();
  console.log(`   ✓ ${marketplaceAddr}`);

  // === 4. PixensAuctions ===
  console.log('4/4 Deploying PixensAuctions...');
  const Auctions = await ethers.getContractFactory('PixensAuctions');
  const auctions = await Auctions.deploy(feeRecipient);
  await auctions.waitForDeployment();
  const auctionsAddr = await auctions.getAddress();
  console.log(`   ✓ ${auctionsAddr}`);

  console.log('───────────────────────────────────────────────────────────');
  console.log('Wiring roles + permissions...');

  // Re-attach Phase 1 contracts to call admin fns
  const pixens = await ethers.getContractAt('PixensGenesis', genesisAddr);

  // Eggs roles for Breeding
  console.log('  → Grant MINTER_ROLE on Eggs to Breeding...');
  await (await eggs.grantRole(await eggs.MINTER_ROLE(), breedingAddr)).wait();
  console.log('  → Grant HATCHER_ROLE on Eggs to Breeding...');
  await (await eggs.grantRole(await eggs.HATCHER_ROLE(), breedingAddr)).wait();

  // Genesis hatcher
  console.log('  → Genesis.setHatcher(Breeding)...');
  await (await pixens.setHatcher(breedingAddr)).wait();

  // Marketplace allow all 3 collections
  console.log('  → Marketplace.allowedCollection × 3...');
  await (await marketplace.setCollectionAllowed(genesisAddr, true)).wait();
  await (await marketplace.setCollectionAllowed(petsAddr, true)).wait();
  await (await marketplace.setCollectionAllowed(eggsAddr, true)).wait();

  // Auctions allow all 3 collections
  console.log('  → Auctions.allowedCollection × 3...');
  await (await auctions.setCollectionAllowed(genesisAddr, true)).wait();
  await (await auctions.setCollectionAllowed(petsAddr, true)).wait();
  await (await auctions.setCollectionAllowed(eggsAddr, true)).wait();

  console.log('───────────────────────────────────────────────────────────');
  console.log('Sanity reads:');
  console.log(`  Eggs hasMINTER(Breeding):  ${await eggs.hasRole(await eggs.MINTER_ROLE(), breedingAddr)}`);
  console.log(`  Eggs hasHATCHER(Breeding): ${await eggs.hasRole(await eggs.HATCHER_ROLE(), breedingAddr)}`);
  console.log(`  Genesis.hatcher():         ${await pixens.hatcher()}`);
  console.log(`  Breeding #1 cost (wei):    ${(await breeding.breedCostWei(0)).toString()}`);
  console.log(`  Marketplace fee bps:       ${await marketplace.platformFeeBps()}`);
  console.log(`  Auctions min duration:     ${await auctions.MIN_DURATION ? await auctions.MIN_DURATION() : '(constant ≥3600s per R35 fix)'}`);
  console.log('───────────────────────────────────────────────────────────');

  // === Persist ===
  data.contracts.PixensEggs = eggsAddr;
  data.contracts.PixensBreeding = breedingAddr;
  data.contracts.PixensMarketplace = marketplaceAddr;
  data.contracts.PixensAuctions = auctionsAddr;
  data.deployedAt = new Date().toISOString();
  data.notes = {
    ...(data.notes ?? {}),
    phase2DeployedAt: new Date().toISOString(),
    phase2DeployReason: 'Eggs + Breeding + Marketplace + Auctions. Tournament/VRF skipped per Grega R35 (UI locked / no active consumers).',
  };
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  console.log(`Wrote ${file}`);

  // Mirror to frontend
  const feAddr = path.join(__dirname, '..', '..', 'frontend', 'src', 'contracts', 'addresses.json');
  let feJson: Record<string, unknown> = {};
  if (fs.existsSync(feAddr)) feJson = JSON.parse(fs.readFileSync(feAddr, 'utf8'));
  if (!feJson['56']) feJson['56'] = {};
  const ch56 = feJson['56'] as Record<string, string>;
  ch56.PixensEggs = eggsAddr;
  ch56.PixensBreeding = breedingAddr;
  ch56.PixensMarketplace = marketplaceAddr;
  ch56.PixensAuctions = auctionsAddr;
  fs.writeFileSync(feAddr, JSON.stringify(feJson, null, 2) + '\n');
  console.log(`Mirrored to ${feAddr}`);

  console.log('═══════════════════════════════════════════════════════════');
  console.log('MAINNET PHASE 2 COMPLETE.');
  console.log();
  console.log(`PixensEggs:        ${eggsAddr}`);
  console.log(`PixensBreeding:    ${breedingAddr}`);
  console.log(`PixensMarketplace: ${marketplaceAddr}`);
  console.log(`PixensAuctions:    ${auctionsAddr}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
