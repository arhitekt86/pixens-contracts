// Quick read-only verify of trustedSigner across multiple RPC endpoints.
// Run: pnpm hardhat run scripts/verify-signer.ts --network bscMainnet
import { ethers } from 'hardhat';

const BREEDING = '0x26cfC24199fc251df7e1A0583913664F5abf614d';
const RPC_FALLBACKS = [
  'https://bsc-dataseed1.binance.org',
  'https://bsc-dataseed2.binance.org',
  'https://bsc-dataseed3.binance.org',
  'https://rpc.ankr.com/bsc',
];
const ABI = ['function trustedSigner() view returns (address)', 'function owner() view returns (address)'];

async function main() {
  const block = await ethers.provider.getBlockNumber();
  console.log('Default RPC block height:', block);
  console.log();

  for (const rpc of RPC_FALLBACKS) {
    try {
      const provider = new ethers.JsonRpcProvider(rpc);
      const blockN = await provider.getBlockNumber();
      const breeding = new ethers.Contract(BREEDING, ABI, provider);
      const ts = await breeding.trustedSigner();
      const owner = await breeding.owner();
      console.log(`${rpc}`);
      console.log(`  block:            ${blockN}`);
      console.log(`  owner:            ${owner}`);
      console.log(`  trustedSigner:    ${ts}`);
      console.log();
    } catch (e: any) {
      console.log(`${rpc}  → error: ${e.message}`);
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
