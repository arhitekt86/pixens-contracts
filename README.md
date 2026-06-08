# PIXENS

A browser-based pixel-art PvP arcade where one NFT collection powers every game, built on **BNB Smart Chain (BSC)** and compatible with other EVM networks.

PIXENS lets players mint NFT fighters, battle across multiple PvP games (a color-match puzzle battler, a tower-defense arena, chess and more), breed new fighters, and trade everything on a player-owned marketplace. This repository contains the project's Solidity smart contracts, deployment scripts and tests.

Live at **https://pixens.io**.

## Technology Stack

- **Blockchain**: BNB Smart Chain + EVM-compatible chains
- **Smart Contracts**: Solidity ^0.8.27, OpenZeppelin Contracts v5
- **Frontend**: React 18 + Vite + TypeScript, wagmi + viem + RainbowKit
- **Development**: Hardhat, TypeChain, Ethers v6, EIP-2981 royalties, Chainlink price feeds

## Supported Networks

- **BNB Smart Chain Mainnet** (Chain ID: 56)
- **BNB Smart Chain Testnet** (Chain ID: 97)

## Contract Addresses

All mainnet contracts are deployed and verified on BscScan.

| Contract | BNB Mainnet (56) | BNB Testnet (97) |
|----------|------------------|------------------|
| PixensGenesis (NFT fighters) | `0xA3f51734fF29BF15DCd90529eD22De9F60cF76f0` | `0x4AEC678b68A855b523664329C8ec995ADBc78B32` |
| PixensPets (NFT pets) | `0x67975bAB98378C543EF88912ea39040609e10E03` | `0x7c1C131Fc02b87db8F115B642e33465e444a2b7b` |
| PixensEggs (NFT eggs) | `0x7233326Aa6D000B1Fc75c74185387Acc0472e79f` | `0x05B9f24C54c3F9F66c962c65bBCDb695624b5603` |
| PixensBreeding | `0x26cfC24199fc251df7e1A0583913664F5abf614d` | `0x26F3e317C529178e161b05c9b4773d46DC7dbE37` |
| PixensMarketplace | `0x6078f470B5FEC39e6627B8a08Ad171b182A65Fb9` | `0x92eeD9De4FE4B42d074220aAB08e518053824753` |
| PixensAuctions | `0x7B6ba741B114a9E7fF05C9425577b48671D3032B` | `0x21aa38fB4dEe92b68B55feA6B62445556992dfd9` |
| PixensPresale | `0x76D430F35f73B6Af8C72BCdF2aF0D40f6478B540` | `0x61A9e9E2e6B516A5eA68bE54459a4908A607c205` |
| $PIXENS Token (BEP-20) | TGE pending | - |

The `$PIXENS` BEP-20 token is deployed at the Token Generation Event (TGE), following the presale. In-game PXS rewards convert to `$PIXENS` at TGE. `PixensTournament` and `PixensVRF` sources are included in this repo and live on testnet; mainnet deployment is gated behind their consumer features going live.

## Features

- **One NFT, every game** - a single Pixen NFT fighter plays across Block Arena (color-match puzzle battler), Pixen Defense (tower-defense PvP), Chess, Mine and more arcade modes.
- **On-chain NFT minting** - ERC-721 collections with tier pricing and EIP-2981 royalties: Genesis fighters (15,000 cap) and Pets (30,000 cap).
- **NFT breeding** - combine two Pixens into an Egg NFT, then hatch a brand-new fighter with inherited traits.
- **Player-owned economy** - fixed-price Marketplace plus timed Auctions with anti-snipe extension, for fighters, pets and eggs, with a platform fee + creator royalty split.
- **USD-priced presale** - Chainlink BNB/USD oracle pricing, with on-chain BNB referral payouts (10%) and a pre-TGE staking bonus.
- **Secure by design** - OpenZeppelin v5, role-based access control, ReentrancyGuard, server-signed actions via ECDSA, and every mainnet contract verified on BscScan.

## Contracts

| File | Purpose |
|------|---------|
| `PixensGenesis.sol` | ERC-721, 15K cap, tier pricing (Genesis / Origin / Standard), EIP-2981 royalty |
| `PixensPets.sol` | ERC-721, 30K cap, flat mint |
| `PixensEggs.sol` | ERC-721 with MINTER / HATCHER roles, burn-on-hatch |
| `PixensBreeding.sol` | Burn-counter + BNB cost + signed rarity -> mint Egg |
| `PixensMarketplace.sol` | Fixed-price listings, EIP-2981 royalty, platform fee |
| `PixensAuctions.sol` | Timed auctions, escrowed bids, anti-snipe extend |
| `PixensPresale.sol` | USD-priced stages (Chainlink oracle), BNB referral payouts, pre-TGE staking |
| `PixensTournament.sol` | Entry fee escrow + server-signed prize payout |
| `PixensVRF.sol` | Random source - MODE_SIGNED (testnet) / MODE_VRF (later) |
| `SignedActionLib.sol` | ECDSA helper for server-signed actions |

## Repository Structure

```
contracts/          Solidity sources (Genesis, Pets, Eggs, Breeding,
                    Marketplace, Auctions, Presale, VRF, SignedActionLib)
scripts/            Deployment and verification scripts
test/               Mocha + Ethers contract tests
deployments/        Per-network deployed address registry (JSON)
hardhat.config.ts   Hardhat configuration (BSC mainnet + testnet)
.env.example        Environment template (no secrets committed)
```

## Build & Test

```bash
pnpm install
pnpm compile          # compile contracts
pnpm test             # run the test suite
pnpm deploy:testnet   # deploy to BSC testnet
pnpm deploy:mainnet   # deploy to BSC mainnet
```

Create a `.env` from `.env.example` and supply your own `PRIVATE_KEY` and `BSCSCAN_API_KEY`. Secrets are never committed (`.env` is git-ignored).

## Links

- Website: https://pixens.io
- X / Twitter: https://x.com/playpixens
- Telegram: https://t.me/playpixens
- YouTube: https://www.youtube.com/@pixensbsc

## License

MIT
