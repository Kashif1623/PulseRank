// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import {Ownable2StepUpgradeable} from "@openzeppelin/contracts-upgradeable/access/Ownable2StepUpgradeable.sol";
import {EIP712Upgradeable} from "@openzeppelin/contracts-upgradeable/utils/cryptography/EIP712Upgradeable.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

/// @title PulseReceiptRegistry
/// @notice Records that an issuer signed a receipt, NEVER that its claims or outcomes are true.
/// @dev Permissionless submission and issuer labels confer no endorsement or trust. Signature
///      validity is checked at submission, including ERC-1271 wallets; historical entries are
///      not revalidated. Deploy behind an ERC1967Proxy and initialize atomically. No custody
///      or payment logic. Future upgrades must preserve storage, the domain and no-custody policy.
/// @dev Non-custodial by design: no function accepts, credits, holds or moves value, and native value is rejected.
///      Nobody can stop an unsolicited ERC-20 or forced native transfer to this address. Such assets are not part of any
///      supported flow and are not recoverable without a timelocked upgrade, so never send tokens here.
contract PulseReceiptRegistry is Initializable, UUPSUpgradeable, Ownable2StepUpgradeable, EIP712Upgradeable {
    uint256 public constant MIN_UPGRADE_DELAY = 2 days;
    uint256 public constant MAX_UPGRADE_DELAY = 30 days;
    uint256 public constant MAX_METADATA_BYTES = 1024;
    uint256 public constant MAX_URI_BYTES = 512;
    uint256 public constant MAX_SCHEMA_URI_BYTES = 512;
    uint256 public constant MAX_ISSUER_LABEL_BYTES = 128;
    uint256 public constant MAX_PAGE_SIZE = 100;
    bytes32 public constant RECEIPT_TYPEHASH = keccak256(
        "Receipt(address agent,bytes32 receiptHash,bytes32 schemaId,uint8 outcome,bytes32 uriHash,uint64 issuedAt,uint64 expiry,bytes32 nonce)"
    );

    struct Schema {
        bool active;
        string uri;
        uint64 addedAt;
    }

    /// @notice Exact signed payload; outcome is 0 unknown, 1 succeeded, 2 failed, 3 partial.
    /// @dev expiry limits submission time, not the lifespan of the immutable historical entry.
    struct Receipt {
        address agent;
        bytes32 receiptHash;
        bytes32 schemaId;
        uint8 outcome;
        bytes32 uriHash;
        uint64 issuedAt;
        uint64 expiry;
        bytes32 nonce;
    }

    /// @notice Append-only record of an issuer's signed claim, not proof of its truth.
    /// @dev version and metadata describe this registry's entry representation. V1 always
    ///      stores version=1 and empty metadata (therefore <=1024 bytes). The exact Receipt
    ///      signature has no extension fields: submitters cannot attach unsigned metadata.
    ///      Keep this struct's layout/stride unchanged in upgrades; use separate storage
    ///      for future extensions rather than appending fields to this array element type.
    struct Entry {
        address issuer;
        address submitter;
        bytes32 receiptHash;
        bytes32 schemaId;
        uint8 outcome;
        uint64 issuedAt;
        uint64 submittedAt;
        uint64 version;
        bytes metadata;
    }

    // Storage order is part of the upgrade interface. Consume the gap for new fields.
    uint256 public upgradeDelay;
    address public proposedImplementation;
    uint256 public upgradeEffectiveAt;
    mapping(bytes32 => Schema) public schemas;
    mapping(address => Entry[]) private _entries;
    mapping(address => mapping(bytes32 => bool)) public usedNonce;
    mapping(address => mapping(address => mapping(bytes32 => bool))) private _hasReceipt;
    mapping(address => string) public issuerLabel;
    uint256[50] private __gap;

    error InvalidDelay();
    error InvalidImplementation();
    error NoProposal();
    error UnexpectedImplementation();
    error TimelockNotExpired();
    error RenounceDisabled();
    error NativeValueNotAccepted();
    error ZeroAddress();
    error InvalidSchema();
    error SchemaInactive();
    error DataTooLong();
    error InvalidURIHash();
    error InvalidOutcome();
    error FutureReceipt();
    error SignatureExpired();
    error NonceUsed();
    error DuplicateReceipt();
    error InvalidSignature();
    error EntryOutOfBounds();

    event RegistryConfigured(address indexed initialOwner, uint256 upgradeDelay);
    event UpgradeProposed(address indexed implementation, uint256 effectiveAt);
    event UpgradeCancelled(address indexed implementation);
    event SchemaSet(bytes32 indexed schemaId, bool active, string uri, uint64 addedAt);
    event IssuerLabelSet(address indexed issuer, string label);
    event ReceiptRecorded(
        address indexed agent, address indexed issuer, bytes32 indexed receiptHash,
        bytes32 schemaId, uint8 outcome, string uri
    );

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @notice Initialize proxy administration, fixed upgrade delay, and the receipt domain.
    /// @param initialOwner Nonzero schema/label/upgrade administrator, not a trusted issuer role.
    /// @param upgradeDelay_ Timelock duration in seconds (2 days..30 days).
    function initialize(address initialOwner, uint256 upgradeDelay_) external initializer {
        if (upgradeDelay_ < MIN_UPGRADE_DELAY || upgradeDelay_ > MAX_UPGRADE_DELAY) revert InvalidDelay();
        __Ownable_init(initialOwner);
        __Ownable2Step_init();
        __UUPSUpgradeable_init();
        __EIP712_init("PulseRank Receipts", "1");
        upgradeDelay = upgradeDelay_;
        emit RegistryConfigured(initialOwner, upgradeDelay_);
    }

    /// @notice Schedule an implementation; replacing a proposal restarts the full delay.
    /// @dev UUPS compatibility is additionally checked by OpenZeppelin at execution.
    function proposeUpgrade(address newImplementation) external onlyOwner {
        if (newImplementation.code.length == 0) revert InvalidImplementation();
        proposedImplementation = newImplementation;
        upgradeEffectiveAt = block.timestamp + upgradeDelay;
        emit UpgradeProposed(newImplementation, upgradeEffectiveAt);
    }

    /// @notice Cancel the outstanding upgrade, including one whose delay has elapsed.
    function cancelUpgrade() external onlyOwner {
        address implementation = proposedImplementation;
        if (implementation == address(0)) revert NoProposal();
        delete proposedImplementation;
        delete upgradeEffectiveAt;
        emit UpgradeCancelled(implementation);
    }

    /// @notice Execute the scheduled UUPS upgrade, optionally with migration calldata, without value.
    /// @dev OZ 5.1 declares this payable; Solidity forbids a nonpayable override. All value is rejected.
    function upgradeToAndCall(address newImplementation, bytes memory data) public payable override {
        if (msg.value != 0) revert NativeValueNotAccepted();
        super.upgradeToAndCall(newImplementation, data);
    }

    /// @notice Ownership renunciation is permanently disabled; use two-step transfer instead.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    /// @notice Create or update a schema; disabling it only blocks future receipt submission.
    /// @dev addedAt is the first registration time and does not change on subsequent updates.
    function setSchema(bytes32 schemaId, bool active, string calldata uri) external onlyOwner {
        if (schemaId == bytes32(0)) revert InvalidSchema();
        if (bytes(uri).length > MAX_SCHEMA_URI_BYTES) revert DataTooLong();
        Schema storage s = schemas[schemaId];
        if (s.addedAt == 0) s.addedAt = uint64(block.timestamp);
        s.active = active;
        s.uri = uri;
        emit SchemaSet(schemaId, active, uri, s.addedAt);
    }

    /// @notice Set display text only; a label NEVER makes an issuer trusted or authoritative.
    /// @dev Maximum 128 UTF-8 bytes, not characters. Empty text clears the label.
    function setIssuerLabel(address issuer, string calldata label) external onlyOwner {
        if (issuer == address(0)) revert ZeroAddress();
        if (bytes(label).length > MAX_ISSUER_LABEL_BYTES) revert DataTooLong();
        issuerLabel[issuer] = label;
        emit IssuerLabelSet(issuer, label);
    }

    /// @notice Record that issuer signed r; any relayer may submit. This does NOT verify truth.
    /// @dev URI is committed by the signature and emitted, not stored. Nonces are global per
    ///      issuer within this registry. Schema deactivation never removes historical entries.
    ///      SignatureChecker uses a static call for ERC-1271, so the signer cannot mutate state
    ///      through callbacks. Failed validation rolls back nonce consumption and all storage.
    function submitReceipt(Receipt calldata r, string calldata uri, address issuer, bytes calldata signature)
        external
    {
        if (issuer == address(0) || r.agent == address(0)) revert ZeroAddress();
        if (bytes(uri).length > MAX_URI_BYTES) revert DataTooLong();
        if (keccak256(bytes(uri)) != r.uriHash) revert InvalidURIHash();
        if (r.outcome > 3) revert InvalidOutcome();
        if (!schemas[r.schemaId].active) revert SchemaInactive();
        if (r.issuedAt > block.timestamp) revert FutureReceipt();
        if (r.expiry != 0 && r.expiry < block.timestamp) revert SignatureExpired();
        if (usedNonce[issuer][r.nonce]) revert NonceUsed();
        if (_hasReceipt[r.agent][issuer][r.receiptHash]) revert DuplicateReceipt();
        usedNonce[issuer][r.nonce] = true;
        if (!SignatureChecker.isValidSignatureNow(issuer, receiptDigest(r), signature)) revert InvalidSignature();
        _hasReceipt[r.agent][issuer][r.receiptHash] = true;
        _entries[r.agent].push(Entry({
            issuer: issuer,
            submitter: msg.sender,
            receiptHash: r.receiptHash,
            schemaId: r.schemaId,
            outcome: r.outcome,
            issuedAt: r.issuedAt,
            submittedAt: uint64(block.timestamp),
            version: 1,
            metadata: hex""
        }));
        emit ReceiptRecorded(r.agent, issuer, r.receiptHash, r.schemaId, r.outcome, uri);
    }

    /// @notice Compute the EIP-712 digest without judging schema, time, nonce or signature validity.
    /// @dev Domain: name="PulseRank Receipts", version="1", current chainId, proxy address.
    ///      Keep this domain and type encoding unchanged in compatible future implementations.
    function receiptDigest(Receipt calldata r) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(
            RECEIPT_TYPEHASH, r.agent, r.receiptHash, r.schemaId, r.outcome,
            r.uriHash, r.issuedAt, r.expiry, r.nonce
        )));
    }

    /// @notice Number of historical entries for an agent, in submission order.
    function entryCount(address agent) external view returns (uint256) {
        return _entries[agent].length;
    }

    /// @notice Return a zero-based entry; unknown agents or invalid indexes revert.
    function entryAt(address agent, uint256 i) external view returns (Entry memory) {
        if (i >= _entries[agent].length) revert EntryOutOfBounds();
        return _entries[agent][i];
    }

    /// @notice Return entries in ascending submission order; limit is clamped to 100.
    /// @dev Out-of-range offsets and zero limits return empty arrays, without offset overflow.
    function getEntries(address agent, uint256 offset, uint256 limit) external view returns (Entry[] memory list) {
        uint256 total = _entries[agent].length;
        if (offset >= total || limit == 0) return new Entry[](0);
        if (limit > MAX_PAGE_SIZE) limit = MAX_PAGE_SIZE;
        uint256 remaining = total - offset;
        if (limit > remaining) limit = remaining;
        list = new Entry[](limit);
        for (uint256 i; i < limit; ++i) {
            list[i] = _entries[agent][offset + i];
        }
    }

    /// @notice Whether this exact agent/issuer/hash tuple has ever been recorded; not a trust verdict.
    function hasReceipt(address agent, address issuer, bytes32 receiptHash) external view returns (bool) {
        return _hasReceipt[agent][issuer][receiptHash];
    }

    /// @notice Version of this registry's entry representation, not an issuer-defined schema version.
    function schemaVersion() external pure returns (uint256) { return 1; }

    /// @notice Version of this implementation's public behavior.
    function contractVersion() external pure returns (uint256) { return 1; }

    function _authorizeUpgrade(address newImplementation) internal override onlyOwner {
        if (proposedImplementation == address(0)) revert NoProposal();
        if (newImplementation != proposedImplementation) revert UnexpectedImplementation();
        if (block.timestamp < upgradeEffectiveAt) revert TimelockNotExpired();
        if (newImplementation.code.length == 0) revert InvalidImplementation();
        delete proposedImplementation;
        delete upgradeEffectiveAt;
    }
}
