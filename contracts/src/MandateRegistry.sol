// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title MandateRegistry — on-chain, auditable record of settled Payment Mandates.
/// @notice HSP's core idea is that an agent payment leaves a verifiable financial
///         document on-chain, not just a transfer. For every settlement the
///         Gateway executes, it records the mandate hash, the parties, the asset
///         and the amount here. Anyone can later recompute the mandate hash from
///         the signed mandate and match it against this registry entry plus the
///         ERC-20 transfer in the same transaction batch.
/// @dev Only the Gateway address set at construction may record settlements,
///      and each mandate nonce (scoped to its payer) can be settled only once —
///      replay protection lives on-chain, not just in the Gateway's memory.
contract MandateRegistry {
    struct Settlement {
        bytes32 mandateHash;
        address payer;
        address payee;
        address token;
        uint256 amount;
        bytes32 purposeHash;
        uint256 settledAt;
    }

    address public immutable gateway;
    uint256 public settlementCount;
    mapping(uint256 => Settlement) public settlements;
    mapping(address => mapping(bytes32 => bool)) public nonceUsed;

    event SettlementRecorded(
        uint256 indexed id,
        bytes32 indexed mandateHash,
        address indexed payer,
        address payee,
        address token,
        uint256 amount,
        bytes32 purposeHash
    );

    error NotGateway();
    error NonceAlreadyUsed();

    constructor(address gateway_) {
        gateway = gateway_;
    }

    /// @notice Record a settlement. Called by the Gateway in the same flow that
    ///         moves the funds. `nonce` is the mandate's unique nonce.
    function record(
        bytes32 mandateHash,
        address payer,
        address payee,
        address token,
        uint256 amount,
        bytes32 purposeHash,
        bytes32 nonce
    ) external returns (uint256 id) {
        if (msg.sender != gateway) revert NotGateway();
        if (nonceUsed[payer][nonce]) revert NonceAlreadyUsed();
        nonceUsed[payer][nonce] = true;

        id = settlementCount++;
        settlements[id] = Settlement({
            mandateHash: mandateHash,
            payer: payer,
            payee: payee,
            token: token,
            amount: amount,
            purposeHash: purposeHash,
            settledAt: block.timestamp
        });

        emit SettlementRecorded(id, mandateHash, payer, payee, token, amount, purposeHash);
    }
}
