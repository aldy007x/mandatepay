// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";

/// @title TestUSDC — testnet-only settlement token for MandatePay demos.
/// @notice 6-decimal ERC-20 with EIP-2612 permit so the Gateway can settle a
///         signed Payment Mandate with a single permit + transferFrom, exactly
///         the gasless-authorization pattern HSP/x402 flows use. The public
///         `faucet` mint exists ONLY for testnet demonstrations; this token has
///         no value and must never be deployed as a mainnet settlement asset.
contract TestUSDC is ERC20Permit {
    constructor() ERC20("Test USD Coin", "tUSDC") ERC20Permit("Test USD Coin") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    /// @notice Testnet demo faucet: mint up to 10,000 tUSDC per call.
    function faucet(uint256 amount) external {
        require(amount <= 10_000 * 1e6, "faucet cap");
        _mint(msg.sender, amount);
    }
}
