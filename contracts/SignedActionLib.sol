// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

/**
 * @title SignedActionLib
 * @notice ECDSA verification helper for off-chain → on-chain bridges.
 * @dev    Used by PixensTournament + PixensBreeding (hatch reveal) to
 *         accept results computed by the trusted server.
 *
 *         The server holds a private key. When it produces an outcome
 *         the user wants to claim on-chain (tournament win, hatch
 *         result, etc.), it signs:
 *
 *             keccak256(abi.encode(domain, action_payload, expiry))
 *
 *         The user submits the payload + signature; the contract
 *         verifies against the trusted server's public address.
 *         Replay protection via per-action nonce + expiry timestamp.
 *
 *         Security model: the SERVER private key is the trust root.
 *         Anyone with the key can sign arbitrary outcomes — so it
 *         MUST be:
 *           - stored in a hardware wallet OR managed via cloud KMS
 *             (AWS KMS, Google Cloud HSM)
 *           - rotatable via admin function on the consuming contract
 *           - segregated from the deployer / owner key
 *
 *         This is an industry-standard pattern (used by Axie Infinity
 *         for marketplace settlements, OpenSea for off-chain orders,
 *         many GameFi titles for prize distribution).
 */
library SignedActionLib {
    using ECDSA for bytes32;
    using MessageHashUtils for bytes32;

    /** Verify a server signature over `digest` is from `expectedSigner`.
     *  Returns true on match. The caller is responsible for constructing
     *  the digest in a way that includes:
     *    - a domain separator (contract address + chain id)
     *    - an action discriminator (string like "TOURNAMENT_WIN")
     *    - the action payload (winner address, prize amount, etc.)
     *    - an expiry timestamp
     *    - a nonce (per-user or per-action)
     *
     *  See `PixensTournament.claimPrize` for a reference pattern. */
    function verify(
        bytes32 digest,
        bytes calldata signature,
        address expectedSigner
    ) internal pure returns (bool) {
        bytes32 ethSignedDigest = digest.toEthSignedMessageHash();
        address recovered = ethSignedDigest.recover(signature);
        return recovered == expectedSigner && recovered != address(0);
    }

    /** Helper to build a deterministic digest for a tournament prize
     *  payout. Server signs the same byte sequence to authorize the
     *  user to call `claimPrize`. */
    function tournamentDigest(
        address contractAddr,
        uint256 chainId,
        address winner,
        uint256 tournamentId,
        uint256 prizeAmount,
        uint256 nonce,
        uint256 expiry
    ) internal pure returns (bytes32) {
        return keccak256(abi.encode(
            "PIXENS_TOURNAMENT_PAYOUT_V1",
            contractAddr,
            chainId,
            winner,
            tournamentId,
            prizeAmount,
            nonce,
            expiry
        ));
    }

    /** Digest for hatch reveal — server provides the resulting Pixen's
     *  trait hash + final tier so the contract can mint deterministically
     *  without re-running the off-chain rarity roll. */
    function hatchRevealDigest(
        address contractAddr,
        uint256 chainId,
        address recipient,
        uint256 eggId,
        uint8 finalTier,
        bytes32 traitsHash,
        uint256 nonce,
        uint256 expiry
    ) internal pure returns (bytes32) {
        return keccak256(abi.encode(
            "PIXENS_HATCH_REVEAL_V1",
            contractAddr,
            chainId,
            recipient,
            eggId,
            finalTier,
            traitsHash,
            nonce,
            expiry
        ));
    }
}
