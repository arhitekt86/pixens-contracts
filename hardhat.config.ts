// PIXENS — Hardhat config (BSC testnet + mainnet).
//
// Reads private key + RPC + BscScan API key from .env (see .env.example).
// NEVER commit .env. Mainnet section is intentionally separate from
// testnet so we can't accidentally deploy to mainnet.
import { HardhatUserConfig } from 'hardhat/config';
import '@nomicfoundation/hardhat-toolbox';
import * as dotenv from 'dotenv';

dotenv.config();

const PRIVATE_KEY = process.env.PRIVATE_KEY ?? '';
const BSCSCAN_API_KEY = process.env.BSCSCAN_API_KEY ?? '';

// Public RPC endpoints (rate-limited but free). For production-volume
// minting you'll want a paid RPC (e.g. Ankr, QuickNode, Alchemy).
const BSC_TESTNET_RPC = process.env.BSC_TESTNET_RPC
  ?? 'https://data-seed-prebsc-1-s1.binance.org:8545';
const BSC_MAINNET_RPC = process.env.BSC_MAINNET_RPC
  ?? 'https://bsc-dataseed1.binance.org';

const config: HardhatUserConfig = {
  solidity: {
    // 0.8.27 needed because OpenZeppelin v5.6 Bytes.sol uses `mcopy` in
    // inline assembly (parser-level requires 0.8.25+). The compiler is
    // smart enough to emit a fallback when evmVersion=shanghai so the
    // resulting bytecode is BSC-compatible.
    version: '0.8.27',
    settings: {
      optimizer: {
        enabled: true,
        runs: 200,
      },
      // BSC mainnet supports Cancun EVM as of the Pascal hardfork (2024).
      // OZ 5.6 Bytes.sol uses `mcopy` (Cancun opcode) so we need it.
      // Testnet (Chapel) has had Cancun even earlier.
      evmVersion: 'cancun',
      // viaIR enabled for "stack too deep" relief in PixensBreeding.breed
      // (audit 2026-05-05 added nonce mapping → push the breed function
      // over the EVM stack frame limit). viaIR routes through the Yul IR
      // optimizer which restructures locals to fit. Adds ~20% compile
      // time but produces equivalent (often slightly smaller) bytecode.
      viaIR: true,
    },
  },
  networks: {
    bscTestnet: {
      url: BSC_TESTNET_RPC,
      chainId: 97,
      // Only attach the signer when a private key is actually provided
      // — empty array prevents Hardhat from crashing on cold install.
      accounts: PRIVATE_KEY ? [PRIVATE_KEY] : [],
      gasPrice: 20_000_000_000, // 20 gwei — BSC standard
    },
    bscMainnet: {
      url: BSC_MAINNET_RPC,
      chainId: 56,
      accounts: PRIVATE_KEY ? [PRIVATE_KEY] : [],
      // R35 — BSC mainnet floor is 1 gwei (system-wide minimum since 2024).
      // Network typically clears at 0.05–0.5 gwei. Using 1 gwei = reliable
      // inclusion + ~$0.30 per contract deploy vs ~$7 at 5 gwei.
      // Override via env: GAS_PRICE_GWEI=3 npx hardhat run ... (for tight
      // inclusion during high-traffic windows like token launch hour).
      gasPrice: Number(process.env.GAS_PRICE_GWEI ?? 1) * 1_000_000_000,
    },
  },
  etherscan: {
    // Etherscan API V2 unified mode (post-2024). A SINGLE key from
    // etherscan.io serves all 60+ EVM chains via chainId routing.
    // Old per-chain keys (bscscan.com, polygonscan.com etc.) still work
    // via the object form, but V2 is the new standard. Get the key at:
    // https://etherscan.io/myapikey
    apiKey: BSCSCAN_API_KEY,
  },
};

export default config;
