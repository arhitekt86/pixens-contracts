// Generate a fresh ECDSA keypair for the TRUSTED_SIGNER role.
//
// Run: pnpm hardhat run scripts/genTrustedSigner.ts
//
// Output: prints address + private key to console. SAVE THE PRIVATE KEY
// SECURELY (1Password / Bitwarden) — anyone with this key can sign
// arbitrary tournament/hatch/breed outcomes for PIXENS contracts.
//
// You'll then:
//   1. supabase secrets set TRUSTED_SIGNER_PRIVATE_KEY=0x<paste>
//   2. Update each contract's trustedSigner via setTrustedSigner(address)
//      so the on-chain verification recognizes signatures from this key.

import { ethers } from 'hardhat';

async function main() {
  const wallet = ethers.Wallet.createRandom();
  console.log('═══════════════════════════════════════════════════════════');
  console.log('  PIXENS — TRUSTED SIGNER KEYPAIR GENERATED');
  console.log('═══════════════════════════════════════════════════════════');
  console.log(`Address:     ${wallet.address}`);
  console.log(`Private key: ${wallet.privateKey}`);
  console.log('═══════════════════════════════════════════════════════════');
  console.log('');
  console.log('  NEXT STEPS:');
  console.log('  1. Save the private key in 1Password / Bitwarden / etc.');
  console.log('  2. cd E:/Opus');
  console.log(`  3. supabase secrets set TRUSTED_SIGNER_PRIVATE_KEY=${wallet.privateKey}`);
  console.log('  4. supabase functions deploy sign_action');
  console.log('  5. (Later) update on-chain trustedSigner addresses to:');
  console.log(`     ${wallet.address}`);
  console.log('');
  console.log('  WARNING: this private key prints ONCE. Save it now.');
  console.log('═══════════════════════════════════════════════════════════');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
