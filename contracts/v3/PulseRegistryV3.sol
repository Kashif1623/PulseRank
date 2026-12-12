// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {IRegistryV3, AgentCard} from "./IPulseV3.sol";

/// @title PulseRegistryV3
/// @notice Permanent agent identities, owner-controlled operators, and delayed payouts.
/// @dev Deactivation gates new business, not authority on existing streams. Ownership of
///      individual agents is immutable. All external identity links are UNVERIFIED claims.
contract PulseRegistryV3 is IRegistryV3, Ownable2Step, EIP712, ReentrancyGuard {
    uint256 public constant MAX_OPERATORS = 5;
    bytes32 public constant AGENT_CARD_TYPEHASH = keccak256(
        "AgentCard(address owner,bytes32 name,string profileURI,bytes32 profileHash,uint256 minDailyRate,address payout,address operator,uint64 expiry,bytes32 nonce)"
    );

    uint256 public immutable payoutDelay;
    uint256 public override agentCount;
    mapping(uint256 => Agent) private _agents;
    mapping(bytes32 => uint256) public override agentIdByName;
    mapping(address => uint256[]) private _ownerAgents;
    mapping(uint256 => mapping(address => bool)) private _operators;
    mapping(uint256 => uint256) public operatorCount;
    mapping(address => mapping(bytes32 => bool)) public usedNonce;
    mapping(uint256 => mapping(bytes32 => string)) public override externalIds;

    struct PayoutProposal {
        address payout;
        uint256 effectiveAt;
    }
    mapping(uint256 => PayoutProposal) public pendingPayout;

    error ZeroAddress();
    error InvalidDelay();
    error InvalidName();
    error NameTaken(bytes32 name);
    error UnknownAgent(uint256 agentId);
    error NotAgentOwner();
    error InvalidOperator();
    error OperatorLimit();
    error SignatureExpired();
    error NonceUsed();
    error InvalidSignature();
    error NoProposal();
    error TimelockNotExpired();
    error WrongStatus();
    error RenounceDisabled();

    event RegistryConfigured(uint256 payoutDelay);
    event AgentRegistered(uint256 indexed agentId, address indexed owner, bytes32 indexed name, address payout, string profileURI, bytes32 profileHash, uint256 minDailyRate);
    event AgentCardConsumed(address indexed owner, bytes32 indexed nonce, uint256 indexed agentId);
    event OperatorAdded(uint256 indexed agentId, address indexed operator);
    event OperatorRemoved(uint256 indexed agentId, address indexed operator);
    event PayoutProposed(uint256 indexed agentId, address indexed payout, uint256 effectiveAt);
    event PayoutCommitted(uint256 indexed agentId, address indexed payout);
    event ProfileUpdated(uint256 indexed agentId, string profileURI, bytes32 profileHash, uint256 minDailyRate);
    event AgentDeactivated(uint256 indexed agentId);
    event AgentReactivated(uint256 indexed agentId);
    event ExternalIdLinked(uint256 indexed agentId, bytes32 indexed label, string value);

    modifier onlyAgentOwner(uint256 agentId) {
        if (_agent(agentId).owner != msg.sender) revert NotAgentOwner();
        _;
    }

    /// @notice Configure two-step administration and the immutable 0..7 day payout delay.
    /// @dev There are no mutable protocol parameters; agent payout changes use payoutDelay.
    constructor(address initialOwner, uint256 payoutDelay_)
        Ownable(initialOwner) EIP712("PulseRank AgentCard", "1")
    {
        if (payoutDelay_ > 7 days) revert InvalidDelay();
        payoutDelay = payoutDelay_;
        emit RegistryConfigured(payoutDelay_);
    }

    /// @notice Ownership renunciation is permanently disabled.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    /// @inheritdoc IRegistryV3
    function registerAgent(bytes32 name, string calldata uri, bytes32 profileHash, uint256 minDailyRate, address payout)
        external override nonReentrant returns (uint256)
    {
        return _register(msg.sender, name, uri, profileHash, minDailyRate, payout);
    }

    /// @inheritdoc IRegistryV3
    function registerAgentWithSig(AgentCard calldata card, bytes calldata sig)
        external override nonReentrant returns (uint256 agentId)
    {
        if (card.owner == address(0)) revert ZeroAddress();
        if (block.timestamp > card.expiry) revert SignatureExpired();
        if (usedNonce[card.owner][card.nonce]) revert NonceUsed();
        usedNonce[card.owner][card.nonce] = true;
        if (!isValidCardSignature(card, sig)) {
            revert InvalidSignature();
        }
        agentId = _register(card.owner, card.name, card.profileURI, card.profileHash, card.minDailyRate, card.payout);
        if (card.operator != address(0)) _addOperator(agentId, card.operator);
        emit AgentCardConsumed(card.owner, card.nonce, agentId);
    }

    /// @inheritdoc IRegistryV3
    function isValidCardSignature(AgentCard calldata card, bytes calldata sig) public view override returns (bool) {
        if (card.owner == address(0) || block.timestamp > card.expiry) return false;
        bytes32 structHash = keccak256(abi.encode(
            AGENT_CARD_TYPEHASH, card.owner, card.name, keccak256(bytes(card.profileURI)),
            card.profileHash, card.minDailyRate, card.payout, card.operator, card.expiry, card.nonce
        ));
        return SignatureChecker.isValidSignatureNow(card.owner, _hashTypedDataV4(structHash), sig);
    }

    /// @inheritdoc IRegistryV3
    function isValidName(bytes32 name) public pure override returns (bool) {
        uint256 length;
        bool ended;
        for (uint256 i; i < 32; ++i) {
            uint8 c = uint8(name[i]);
            if (c == 0) {
                ended = true;
            } else {
                if (ended) return false;
                if (!((c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c == 46 || c == 95 || c == 45)) return false;
                ++length;
            }
        }
        return length >= 3;
    }

    /// @inheritdoc IRegistryV3
    function addOperator(uint256 agentId, address op) external override onlyAgentOwner(agentId) {
        _addOperator(agentId, op);
    }

    /// @inheritdoc IRegistryV3
    function removeOperator(uint256 agentId, address op) external override onlyAgentOwner(agentId) {
        if (!_operators[agentId][op]) revert InvalidOperator();
        delete _operators[agentId][op];
        --operatorCount[agentId];
        emit OperatorRemoved(agentId, op);
    }

    /// @inheritdoc IRegistryV3
    function isOperator(uint256 agentId, address who) public view override returns (bool) {
        return _operators[agentId][who];
    }

    /// @inheritdoc IRegistryV3
    function isAuthorizedFor(uint256 agentId, address who) external view override returns (bool) {
        address agentOwner = _agents[agentId].owner;
        return agentOwner != address(0) && (who == agentOwner || _operators[agentId][who]);
    }

    /// @inheritdoc IRegistryV3
    function proposePayout(uint256 agentId, address addr) external override onlyAgentOwner(agentId) {
        if (addr == address(0)) revert ZeroAddress();
        uint256 effectiveAt = block.timestamp + payoutDelay;
        pendingPayout[agentId] = PayoutProposal(addr, effectiveAt);
        emit PayoutProposed(agentId, addr, effectiveAt);
    }

    /// @inheritdoc IRegistryV3
    function commitPayout(uint256 agentId) external override onlyAgentOwner(agentId) {
        PayoutProposal memory p = pendingPayout[agentId];
        if (p.payout == address(0)) revert NoProposal();
        if (block.timestamp < p.effectiveAt) revert TimelockNotExpired();
        _agents[agentId].payout = p.payout;
        delete pendingPayout[agentId];
        emit PayoutCommitted(agentId, p.payout);
    }

    /// @inheritdoc IRegistryV3
    function payoutOf(uint256 agentId) external view override returns (address) {
        return _agent(agentId).payout;
    }

    /// @inheritdoc IRegistryV3
    function updateProfile(uint256 agentId, string calldata uri, bytes32 profileHash, uint256 minDailyRate)
        external override onlyAgentOwner(agentId)
    {
        Agent storage a = _agents[agentId];
        a.profileURI = uri;
        a.profileHash = profileHash;
        a.minDailyRate = minDailyRate;
        emit ProfileUpdated(agentId, uri, profileHash, minDailyRate);
    }

    /// @inheritdoc IRegistryV3
    function deactivate(uint256 agentId) external override onlyAgentOwner(agentId) {
        if (!_agents[agentId].active) revert WrongStatus();
        _agents[agentId].active = false;
        emit AgentDeactivated(agentId);
    }

    /// @inheritdoc IRegistryV3
    function reactivate(uint256 agentId) external override onlyAgentOwner(agentId) {
        if (_agents[agentId].active) revert WrongStatus();
        _agents[agentId].active = true;
        emit AgentReactivated(agentId);
    }

    /// @inheritdoc IRegistryV3
    function linkExternalId(uint256 agentId, bytes32 label, string calldata value)
        external override onlyAgentOwner(agentId)
    {
        externalIds[agentId][label] = value;
        emit ExternalIdLinked(agentId, label, value);
    }

    /// @inheritdoc IRegistryV3
    function getAgent(uint256 agentId) external view override returns (Agent memory) {
        return _agent(agentId);
    }

    /// @inheritdoc IRegistryV3
    function ownerOf(uint256 agentId) external view override returns (address) {
        return _agent(agentId).owner;
    }

    /// @inheritdoc IRegistryV3
    function getAgentsByOwner(address account) external view override returns (uint256[] memory) {
        return _ownerAgents[account];
    }

    function _register(address account, bytes32 name, string memory uri, bytes32 profileHash, uint256 minDailyRate, address payout)
        internal returns (uint256 agentId)
    {
        if (!isValidName(name)) revert InvalidName();
        if (agentIdByName[name] != 0) revert NameTaken(name);
        if (payout == address(0)) payout = account;
        agentId = ++agentCount;
        _agents[agentId] = Agent(name, account, payout, uri, profileHash, minDailyRate, uint64(block.timestamp), true);
        agentIdByName[name] = agentId;
        _ownerAgents[account].push(agentId);
        emit AgentRegistered(agentId, account, name, payout, uri, profileHash, minDailyRate);
    }

    function _addOperator(uint256 agentId, address op) internal {
        if (op == address(0)) revert ZeroAddress();
        if (_operators[agentId][op]) revert InvalidOperator();
        if (operatorCount[agentId] >= MAX_OPERATORS) revert OperatorLimit();
        _operators[agentId][op] = true;
        ++operatorCount[agentId];
        emit OperatorAdded(agentId, op);
    }

    function _agent(uint256 agentId) internal view returns (Agent storage a) {
        a = _agents[agentId];
        if (a.owner == address(0)) revert UnknownAgent(agentId);
    }
}
