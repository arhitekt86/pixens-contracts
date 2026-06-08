// Update on-chain `trustedSigner` address in all signed-action consumers.
// Calls setTrustedSigner(NEW_SIGNER) on PixensTournament + PixensBreeding
// + PixensVRF (each is owner-only, so deployer wallet must run this).
//
// Run: pnpm hardhat run scripts/setTrustedSigner.ts --network bscTestnet
//
// Cost: ~0.0001 tBNB total (3 cheap admin tx).

import { ethers, network } from 'hardhat';
import * as fs from 'node:fs';
import * as path from 'node:path';

// Hardcoded — generated via genTrustedSigner.ts on 2026-05-04.
// Mirrors the address whose private key is stored in Supabase secrets
// as TRUSTED_SIGNER_PRIVATE_KEY.
const NEW_SIGNER = '0xAE32d00189f6aED7a2A4709F4581eB817450Bf5C';

async function main() {
  if (network.name !== 'bscTestnet' && network.name !== 'bsc') {
    throw new Error(`Wrong network: ${network.name}. Use bscTestnet or bsc.`);
  }

  const [signer] = await ethers.getSigners();
  console.log(`Caller:  ${signer.address}`);
  console.log(`Network: ${network.name}`);
  console.log(`New signer: ${NEW_SIGNER}\n`);

  const depPath = path.join(__dirname, '..', 'deployments', `${network.name}.json`);
  const deployment = JSON.parse(fs.readFileSync(depPath, 'utf8'));
  const tournamentAddr = deployment.contracts.PixensTournament.address;
  const breedingAddr   = deployment.contracts.PixensBreeding.address;
  const vrfAddr        = deployment.contracts.PixensVRF.address;

  // Helper to update one contract
  async function update(label: string, addr: string) {
    console.log(`→ ${label} @ ${addr}`);
    const c = await ethers.getContractAt(label, addr, signer);
    const current = await c.trustedSigner();
    if (current.toLowerCase() === NEW_SIGNER.toLowerCase()) {
      console.log(`  already set to ${NEW_SIGNER} — skipping\n`);
      return;
    }
    console.log(`  current:  ${current}`);
    console.log(`  setting:  ${NEW_SIGNER}`);
    const tx = await c.setTrustedSigner(NEW_SIGNER);
    console.log(`  tx: ${tx.hash}`);
    await tx.wait();
    const after = await c.trustedSigner();
    console.log(`  ✓ confirmed (now: ${after})\n`);
  }

  await update('PixensTournament', tournamentAddr);
  await update('PixensBreeding',   breedingAddr);
  await update('PixensVRF',        vrfAddr);

  console.log('═══ ALL TRUSTED SIGNERS UPDATED ═══');
}

main().catch((err) => { console.error(err); process.exit(1); });
