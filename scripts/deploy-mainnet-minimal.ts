// PIXENS — minimal mainnet deploy: ONLY Pixen + Pet NFT contracts.
//
// Per Grega R35 decision: Tournament + VRF locked behind UI SOON state,
// Auctions + Marketplace + Eggs + Breeding deferred to next mainnet
// batch once initial mint cycle proves out the worker pipeline.
//
// Run: pnpm hardhat run scripts/deploy-mainnet-minimal.ts --network bscMainnet
//
// Pre-flight requirements:
//   - .env PRIVATE_KEY funded with ≥0.05 BNB on BSC mainnet
//   - frontend/worker.ts already deployed serving /api/nft/* + /nft/img/*
//   - PIXEN_BASE_URI + PET_BASE_URI in .env (defaults to pixens.io)

import { ethers, network } from 'hardhat';
import * as fs from 'node:fs';
import * as path from 'node:path';

async function main() {
  const [deployer] = await ethers.getSigners();
  const balance = await ethers.provider.getBalance(deployer.address);

  console.log('═══════════════════════════════════════════════════════════');
  console.log(`  PIXENS MAINNET MINIMAL — ${network.name} (chain ${network.config.chainId})`);
  console.log('═══════════════════════════════════════════════════════════');
  console.log(`Deployer:    ${deployer.address}`);
  console.log(`Balance:     ${ethers.formatEther(balance)} BNB`);
  console.log();

  if (network.name !== 'bscMainnet') {
    throw new Error('REFUSING: this script is mainnet-only. Use deploy.ts for testnet.');
  }
  if (balance < ethers.parseEther('0.02')) {
    throw new Error(`Insufficient BNB. Need ≥0.02 BNB for safe deploy. Have ${ethers.formatEther(balance)}.`);
  }

  const pixenBaseURI = process.env.PIXEN_BASE_URI ?? 'https://pixens.io/api/nft/pixen/';
  const petBaseURI = process.env.PET_BASE_URI ?? 'https://pixens.io/api/nft/pet/';
  const royaltyRecipient = process.env.CREATOR_MULTISIG ?? deployer.address;
  const royaltyBps = 250; // 2.5%

  console.log(`Pixen baseURI:    ${pixenBaseURI}`);
  console.log(`Pet baseURI:      ${petBaseURI}`);
  console.log(`Royalty recipient (CREATOR): ${royaltyRecipient}`);
  console.log(`Royalty bps:                  ${royaltyBps} (${royaltyBps / 100}%)`);
  console.log('───────────────────────────────────────────────────────────');

  // === 1. PixensGenesis ===
  console.log('1/2 Deploying PixensGenesis...');
  const Genesis = await ethers.getContractFactory('PixensGenesis');
  const pixens = await Genesis.deploy(pixenBaseURI, royaltyRecipient, royaltyBps);
  await pixens.waitForDeployment();
  const pixensAddr = await pixens.getAddress();
  const pixensTx = pixens.deploymentTransaction();
  console.log(`   ✓ ${pixensAddr}`);
  console.log(`     tx: ${pixensTx?.hash}`);

  // === 2. PixensPets ===
  console.log('2/2 Deploying PixensPets...');
  const Pets = await ethers.getContractFactory('PixensPets');
  const pets = await Pets.deploy(petBaseURI, royaltyRecipient, royaltyBps);
  await pets.waitForDeployment();
  const petsAddr = await pets.getAddress();
  const petsTx = pets.deploymentTransaction();
  console.log(`   ✓ ${petsAddr}`);
  console.log(`     tx: ${petsTx?.hash}`);

  console.log('───────────────────────────────────────────────────────────');
  console.log('Sanity reads:');
  const nextPixenId = await pixens.nextTokenId();
  const nextPetId = await pets.nextTokenId();
  const pixenPrice = await pixens.genesisPrice();
  const petPrice = await pets.mintPrice();
  console.log(`  Genesis nextTokenId: ${nextPixenId} (should be 1)`);
  console.log(`  Pets nextTokenId:    ${nextPetId} (should be 1)`);
  console.log(`  Pixen price:         ${ethers.formatEther(pixenPrice)} BNB (should be 0.05)`);
  console.log(`  Pet price:           ${ethers.formatEther(petPrice)} BNB (should be 0.01)`);
  console.log(`  Pixen tokenURI(1):   ${await pixens.tokenURI(1).catch(() => '(no token #1 — pre-mint, normal)')}`);
  console.log(`  Pet tokenURI(1):     ${await pets.tokenURI(1).catch(() => '(no token #1 — pre-mint, normal)')}`);
  console.log('───────────────────────────────────────────────────────────');

  // === Persist deployments ===
  const outDir = path.join(__dirname, '..', 'deployments');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'bscMainnet.json');
  const existing = fs.existsSync(outPath)
    ? JSON.parse(fs.readFileSync(outPath, 'utf8'))
    : { network: 'bscMainnet', chainId: 56, contracts: {} };
  existing.contracts.PixensGenesis = pixensAddr;
  existing.contracts.PixensPets = petsAddr;
  existing.deployer = deployer.address;
  existing.deployedAt = new Date().toISOString();
  existing.notes = {
    ...(existing.notes ?? {}),
    minimalDeployedAt: new Date().toISOString(),
    minimalDeployReason: 'Day-1 mainnet — only Pixen + Pet NFT contracts. Tournament/VRF/Auctions/Marketplace/Eggs/Breeding pending Grega approval per R35.',
  };
  fs.writeFileSync(outPath, JSON.stringify(existing, null, 2) + '\n');
  console.log(`Wrote ${outPath}`);

  // Mirror to frontend addresses.json
  const feAddr = path.join(__dirname, '..', '..', 'frontend', 'src', 'contracts', 'addresses.json');
  let feJson: Record<string, unknown> = {};
  if (fs.existsSync(feAddr)) {
    feJson = JSON.parse(fs.readFileSync(feAddr, 'utf8'));
  }
  if (!feJson['56']) feJson['56'] = {};
  (feJson['56'] as Record<string, string>).PixensGenesis = pixensAddr;
  (feJson['56'] as Record<string, string>).PixensPets = petsAddr;
  fs.writeFileSync(feAddr, JSON.stringify(feJson, null, 2) + '\n');
  console.log(`Mirrored to ${feAddr}`);

  console.log('═══════════════════════════════════════════════════════════');
  console.log('MAINNET DEPLOY COMPLETE.');
  console.log();
  console.log(`PixensGenesis (mainnet): ${pixensAddr}`);
  console.log(`PixensPets    (mainnet): ${petsAddr}`);
  console.log();
  console.log('BscScan verify (after a couple blocks):');
  console.log(`  npx hardhat verify --network bscMainnet ${pixensAddr} "${pixenBaseURI}" "${royaltyRecipient}" ${royaltyBps}`);
  console.log(`  npx hardhat verify --network bscMainnet ${petsAddr} "${petBaseURI}" "${royaltyRecipient}" ${royaltyBps}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
