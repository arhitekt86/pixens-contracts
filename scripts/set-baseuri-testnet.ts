// PIXENS — point testnet Genesis + Pets baseURI at the new Worker.
// After this, OpenSea testnet (testnets.opensea.io) shows full traits + sprite
// for any minted Pixen / Pet. Allows visual sanity-check before mainnet deploy.

import { ethers } from 'hardhat';
import * as fs from 'node:fs';
import * as path from 'node:path';

async function main() {
  const file = path.join(__dirname, '..', 'deployments', 'bscTestnet.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const genesisAddr = data.contracts.PixensGenesis;
  const petsAddr = data.contracts.PixensPets;

  const PIXEN_URI = 'https://pixens.io/api/nft/pixen/';
  const PET_URI = 'https://pixens.io/api/nft/pet/';

  const genesis = await ethers.getContractAt('PixensGenesis', genesisAddr);
  const pets = await ethers.getContractAt('PixensPets', petsAddr);

  console.log('Genesis:', genesisAddr);
  console.log('Pets:   ', petsAddr);

  const curGen = await genesis.tokenURI(1).catch(() => '(no token #1 yet)');
  const curPet = await pets.tokenURI(1).catch(() => '(no token #1 yet)');
  console.log('Current Genesis tokenURI(1):', curGen);
  console.log('Current Pets tokenURI(1):   ', curPet);

  console.log('───────────────────────────────────────────────────────────');
  console.log('Setting Genesis baseURI →', PIXEN_URI);
  await (await genesis.setBaseURI(PIXEN_URI)).wait();
  console.log('  ✓');

  console.log('Setting Pets baseURI    →', PET_URI);
  await (await pets.setBaseURI(PET_URI)).wait();
  console.log('  ✓');

  console.log('───────────────────────────────────────────────────────────');
  const newGen = await genesis.tokenURI(1).catch(() => '(no token #1)');
  const newPet = await pets.tokenURI(1).catch(() => '(no token #1)');
  console.log('New Genesis tokenURI(1):', newGen);
  console.log('New Pets tokenURI(1):   ', newPet);
}

main().catch((e) => { console.error(e); process.exit(1); });
