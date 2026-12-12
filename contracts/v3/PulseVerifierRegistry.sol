// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IVerifierRegistry} from "./IPulseV3.sol";

/// @title PulseVerifierRegistry
/// @notice USDC-bonded verifiers with delayed exits and a one-time configured task slasher.
/// @dev USDC must be the constructor-selected, non-fee-on-transfer six-decimal token.
///      Withdrawal and slash proceeds are pull payouts; no administrative rescue exists.
///      Bonds remain slashable throughout unbonding, but not after withdrawal credits them.
contract PulseVerifierRegistry is IVerifierRegistry, Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    IERC20 public immutable usdc;
    uint256 public immutable minBond;
    uint256 public immutable unbondingDelay;
    uint256 public immutable override equivocationEvidenceWindow;
    mapping(address => uint256) public override slashableUntil;
    event EvidenceWindowStarted(address indexed verifier, uint256 slashableUntil);
    event EvidenceWindowConfigured(uint256 evidenceWindow);
    error InvalidDelay();
    address public bootstrapper;
    address public slasher;
    mapping(address => VerifierInfo) private _verifiers;
    mapping(address => uint256) public override pendingPayouts;
    mapping(address => uint256) public override openObligations;

    error ZeroAddress();
    error NotAuthorized();
    error AlreadyRegistered();
    error NotRegistered();
    error BondTooLow();
    error ZeroAmount();
    error WrongStatus();
    error WithdrawalNotReady();
    error OutstandingObligations();
    error InvalidObligationCount();
    error NoPayout();
    error RenounceDisabled();

    event ObligationsChanged(address indexed verifier, uint256 count);
    event VerifierRegistryConfigured(address indexed usdc, uint256 minBond, uint256 unbondingDelay, address bootstrapper);
    event SlasherBootstrapped(address indexed bootstrapper, address indexed slasher);
    event VerifierRegistered(address indexed verifier, string uri, uint256 bond);
    event BondToppedUp(address indexed verifier, uint256 amount, uint256 bond);
    event WithdrawalRequested(address indexed verifier, uint256 withdrawAt);
    event BondWithdrawn(address indexed verifier, uint256 amount);
    event VerifierSlashed(address indexed verifier, address indexed recipient, uint256 requested, uint256 amount);
    event PayoutCredited(address indexed recipient, uint256 amount);
    event PayoutClaimed(address indexed recipient, uint256 amount);

    /// @notice Set immutable bond policy and the optional one-shot slasher bootstrapper.
    /// @dev Zero bootstrapper disables bootstrapping. Bond policy has no mutable setters,
    ///      so no additional adminDelay is needed beyond the specified constructor ABI.
    constructor(address initialOwner, IERC20 usdc_, uint256 minBond_, uint256 unbondingDelay_, address bootstrapper_, uint256 equivocationEvidenceWindow_)
        Ownable(initialOwner)
    {
        if (address(usdc_) == address(0)) revert ZeroAddress();
        if (unbondingDelay_ > 60 days || equivocationEvidenceWindow_ < 1 days
            || equivocationEvidenceWindow_ > 60 days) revert InvalidDelay();
        equivocationEvidenceWindow = equivocationEvidenceWindow_;
        usdc = usdc_;
        minBond = minBond_;
        unbondingDelay = unbondingDelay_;
        bootstrapper = bootstrapper_;
        emit VerifierRegistryConfigured(address(usdc_), minBond_, unbondingDelay_, bootstrapper_);
        emit EvidenceWindowConfigured(equivocationEvidenceWindow_);
    }

    /// @notice Ownership renunciation is permanently disabled.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    /// @inheritdoc IVerifierRegistry
    function bootstrapSlasher(address slasher_) external override {
        if (msg.sender != bootstrapper) revert NotAuthorized();
        if (slasher_ == address(0)) revert ZeroAddress();
        bootstrapper = address(0);
        slasher = slasher_;
        emit SlasherBootstrapped(msg.sender, slasher_);
    }

    /// @inheritdoc IVerifierRegistry
    function register(string calldata uri, uint256 bond) external override nonReentrant {
        if (_verifiers[msg.sender].registered) revert AlreadyRegistered();
        if (bond < minBond) revert BondTooLow();
        _verifiers[msg.sender] = VerifierInfo(uri, bond, 0, true, false);
        if (bond != 0) usdc.safeTransferFrom(msg.sender, address(this), bond);
        emit VerifierRegistered(msg.sender, uri, bond);
    }

    /// @inheritdoc IVerifierRegistry
    function topUp(uint256 amount) external override nonReentrant {
        VerifierInfo storage v = _registered(msg.sender);
        if (v.unbonding) revert WrongStatus();
        if (amount == 0) revert ZeroAmount();
        v.bond += amount;
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        emit BondToppedUp(msg.sender, amount, v.bond);
    }

    /// @inheritdoc IVerifierRegistry
    function requestWithdraw() external override {
        VerifierInfo storage v = _registered(msg.sender);
        if (openObligations[msg.sender] != 0) revert OutstandingObligations();
        if (v.unbonding) revert WrongStatus();
        v.unbonding = true;
        v.withdrawAt = block.timestamp + unbondingDelay;
        if (v.withdrawAt <= slashableUntil[msg.sender]) v.withdrawAt = slashableUntil[msg.sender] + 1;
        emit WithdrawalRequested(msg.sender, v.withdrawAt);
    }

    /// @inheritdoc IVerifierRegistry
    function withdraw() external override nonReentrant {
        VerifierInfo storage v = _registered(msg.sender);
        if (openObligations[msg.sender] != 0) revert OutstandingObligations();
        if (!v.unbonding) revert WrongStatus();
        if (block.timestamp < v.withdrawAt || block.timestamp <= slashableUntil[msg.sender]) revert WithdrawalNotReady();
        uint256 amount = v.bond;
        delete _verifiers[msg.sender];
        pendingPayouts[msg.sender] += amount;
        emit BondWithdrawn(msg.sender, amount);
        emit PayoutCredited(msg.sender, amount);
    }

    /// @inheritdoc IVerifierRegistry
    function lockObligation(address verifier, uint256 n) external override {
        if (msg.sender != slasher) revert NotAuthorized();
        if (_verifiers[verifier].unbonding) revert WrongStatus();
        openObligations[verifier] += n;
        emit ObligationsChanged(verifier, openObligations[verifier]);
    }

    /// @inheritdoc IVerifierRegistry
    function unlockObligation(address verifier, uint256 n) external override {
        if (msg.sender != slasher) revert NotAuthorized();
        if (n > openObligations[verifier]) revert InvalidObligationCount();
        if (n == 0) revert InvalidObligationCount();
        openObligations[verifier] -= n;
        slashableUntil[verifier] = block.timestamp + equivocationEvidenceWindow;
        emit EvidenceWindowStarted(verifier, slashableUntil[verifier]);
        emit ObligationsChanged(verifier, openObligations[verifier]);
    }

    /// @inheritdoc IVerifierRegistry
    function slash(address verifier, uint256 amount, address to) external override nonReentrant {
        if (msg.sender != slasher) revert NotAuthorized();
        if (to == address(0)) revert ZeroAddress();
        // Unknown or fully withdrawn verifiers have no slashable bond; report zero.
        VerifierInfo storage v = _verifiers[verifier];
        uint256 actual = amount > v.bond ? v.bond : amount;
        v.bond -= actual;
        pendingPayouts[to] += actual;
        emit VerifierSlashed(verifier, to, amount, actual);
        emit PayoutCredited(to, actual);
    }

    /// @inheritdoc IVerifierRegistry
    function claimPayout() external override nonReentrant {
        uint256 amount = pendingPayouts[msg.sender];
        if (amount == 0) revert NoPayout();
        pendingPayouts[msg.sender] = 0;
        usdc.safeTransfer(msg.sender, amount);
        emit PayoutClaimed(msg.sender, amount);
    }

    /// @inheritdoc IVerifierRegistry
    function isActive(address verifier) external view override returns (bool) {
        VerifierInfo storage v = _verifiers[verifier];
        return v.registered && !v.unbonding && v.bond >= minBond;
    }

    /// @inheritdoc IVerifierRegistry
    function bondOf(address verifier) external view override returns (uint256) {
        return _verifiers[verifier].bond;
    }

    /// @inheritdoc IVerifierRegistry
    function info(address verifier) external view override returns (VerifierInfo memory) {
        return _verifiers[verifier];
    }

    function _registered(address verifier) internal view returns (VerifierInfo storage v) {
        v = _verifiers[verifier];
        if (!v.registered) revert NotRegistered();
    }
}
