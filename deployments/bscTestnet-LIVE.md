# PIXENS — BSC Testnet Deploy (LIVE)

**Deploy date**: 2026-05-04
**Network**: BSC Testnet (Chain ID 97)
**Deployer**: [`0xA48760BBf5e86b18E4faF8228eb9e08a24CB0762`](https://testnet.bscscan.com/address/0xA48760BBf5e86b18E4faF8228eb9e08a24CB0762)
**Royalty / Fee / Trusted Signer**: same as deployer (testnet — change on mainnet to multi-sig)
**Royalty BPS**: 250 (2.5%)

## Contracts (all live on BSC testnet)

| Contract           | Address | BscScan |
|--------------------|---------|---------|
| **PixensGenesis**     | `0x69E4CbF8312453E318Abd8ee577d67c366117709` | [view](https://testnet.bscscan.com/address/0x69E4CbF8312453E318Abd8ee577d67c366117709) |
| **PixensPets**        | `0x445eD4C04C5Ce7244817798160A6bd4445B2f909` | [view](https://testnet.bscscan.com/address/0x445eD4C04C5Ce7244817798160A6bd4445B2f909) |
| **PixensEggs**        | `0xD7852D05E8302AaaBc1feeaDA1b1b64fe1FE576B` | [view](https://testnet.bscscan.com/address/0xD7852D05E8302AaaBc1feeaDA1b1b64fe1FE576B) |
| **PixensBreeding**    | `0xA3f51734fF29BF15DCd90529eD22De9F60cF76f0` | [view](https://testnet.bscscan.com/address/0xA3f51734fF29BF15DCd90529eD22De9F60cF76f0) |
| **PixensTournament**  | `0x67975bAB98378C543EF88912ea39040609e10E03` | [view](https://testnet.bscscan.com/address/0x67975bAB98378C543EF88912ea39040609e10E03) |
| **PixensMarketplace** | `0x7233326Aa6D000B1Fc75c74185387Acc0472e79f` | [view](https://testnet.bscscan.com/address/0x7233326Aa6D000B1Fc75c74185387Acc0472e79f) |
| **PixensAuctions**    | `0x26cfC24199fc251df7e1A0583913664F5abf614d` | [view](https://testnet.bscscan.com/address/0x26cfC24199fc251df7e1A0583913664F5abf614d) |
| **PixensVRF**         | `0x6078f470B5FEC39e6627B8a08Ad171b182A65Fb9` | [view](https://testnet.bscscan.com/address/0x6078f470B5FEC39e6627B8a08Ad171b182A65Fb9) |

## Role wiring (already done)

- ✅ `PixensEggs.MINTER_ROLE` granted to PixensBreeding
- ✅ `PixensEggs.HATCHER_ROLE` granted to PixensBreeding
- ✅ All 3 NFT collections allowed in PixensMarketplace
- ✅ All 3 NFT collections allowed in PixensAuctions
- ✅ PixensBreeding registered as PixensVRF consumer

## How to test on BscScan (no frontend needed)

1. Open any contract address above on BscScan testnet.
2. Click the **"Contract"** tab → **"Write Contract"** (or "Read Contract" for queries).
3. Click **"Connect to Web3"** — connect MetaMask (set to BSC Testnet, Chain ID 97).
4. Pick a function and submit:

### Quick test scenarios

**A) Mint a Pixen** (Genesis tier, ID #1, ~0.05 BNB):
- Open PixensGenesis → Write Contract → `mint`
- `quantity`: `1`
- `payableAmount`: `0.05`
- Click "Write" + confirm in MetaMask

**B) Mint a Pet**:
- Open PixensPets → Write Contract → `mint`
- `quantity`: `1`
- `payableAmount`: `0.005`
- Confirm

**C) List your Pixen on the marketplace**:
- First on PixensGenesis → Write → `setApprovalForAll`: `(0x7233326Aa6D000B1Fc75c74185387Acc0472e79f, true)`
- Then on PixensMarketplace → Write → `list`: `(0x69E4..., 1, 100000000000000000)` (`100000000000000000` = 0.1 BNB)
- A second wallet can call `buy(1)` with `value = 0.1 BNB` to purchase

**D) Auction your Pet**:
- Approve PixensAuctions on PixensPets first
- PixensAuctions → Write → `create(0x445eD4..., 1, "10000000000000000", 3600)` (0.01 BNB start, 1h duration)
- Other wallet bids via `bid(1)` with value > start

## Tournament + Breeding flows

These need **server-signed actions** (the trusted signer key produces ECDSA signatures off-chain that the contract verifies).

For now, all 3 wallet roles (royalty / fee / trusted signer) point at the **deployer wallet**. To test breeding/tournament/hatch, we need a small Node.js worker that:
1. Holds the deployer key
2. Listens for breed/hatch/tournament-end events
3. Signs the appropriate digest from `SignedActionLib.sol`
4. Returns the signature to the user via API

This worker is a separate task — defer until frontend wagmi integration so we have a real flow to test.

## Frontend integration

Addresses are bundled at `frontend/src/contracts/addresses.json` — wagmi hooks + on-chain mint/list/buy flows wire in the next session.

For now you can still test the frontend in pre-contract mode (everything routes through localStorage). The dist rebuild after the addresses copy includes the JSON in the bundle.

## Mainnet path (not yet — testnet first)

When testnet flows pass:
1. Generate **fresh deployer wallet** (separate from your main wallet)
2. Top with ~0.1 BNB
3. Set `ROYALTY_RECIPIENT` + `FEE_RECIPIENT` to a Gnosis Safe multi-sig in `.env`
4. Set `TRUSTED_SIGNER` to a separately-hardened key (HSM/KMS preferred)
5. `pnpm deploy:mainnet`
6. After deploy: `transferOwnership` of all 8 contracts to your main wallet (or multi-sig)
7. Empty deployer wallet + drop the key
