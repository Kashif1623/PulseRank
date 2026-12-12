// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import {Ownable2StepUpgradeable} from "@openzeppelin/contracts-upgradeable/access/Ownable2StepUpgradeable.sol";

/// @title PulseCardRegistry
/// @notice Wallet-published card hashes, monotonic versions and permanent revocation records.
/// @dev Deploy behind an ERC1967Proxy and initialize atomically. No custody or payment logic.
///      Administrative ownership does not authorize editing another wallet's cards.
///      Future implementations must preserve storage, revocation semantics and the no-custody policy.
/// @dev Non-custodial by design: no function accepts, credits, holds or moves value, and native value is rejected.
///      Nobody can stop an unsolicited ERC-20 or forced native transfer to this address. Such assets are not part of any
///      supported flow and are not recoverable without a timelocked upgrade, so never send tokens here.
contract PulseCardRegistry is Initializable, UUPSUpgradeable, Ownable2StepUpgradeable {
    uint256 public constant MIN_UPGRADE_DELAY = 2 days;
    uint256 public constant MAX_UPGRADE_DELAY = 30 days;
    uint256 public constant MAX_METADATA_BYTES = 1024;
    uint256 public constant MAX_SCHEMA_URI_BYTES = 512;

    enum CardStatus { Unknown, Current, Superseded, Revoked }

    struct Schema {
        bool active;
        string uri;
        uint64 addedAt;
    }

    /// @notice A version of zero denotes an unknown record; versions start at one.
    struct CardRecord {
        uint64 version;
        uint64 publishedAt;
        bytes32 schemaId;
        bool revoked;
        bytes metadata;
    }

    // Storage order is part of the upgrade interface. Consume the gap for new fields.
    uint256 public upgradeDelay;
    address public proposedImplementation;
    uint256 public upgradeEffectiveAt;
    mapping(bytes32 => Schema) public schemas;
    mapping(address => mapping(bytes32 => CardRecord)) private _cards;
    mapping(address => bytes32) private _currentCardHash;
    mapping(address => uint64) public minValidVersion;
    uint256[50] private __gap;

    error InvalidDelay();
    error InvalidImplementation();
    error NoProposal();
    error UnexpectedImplementation();
    error TimelockNotExpired();
    error RenounceDisabled();
    error NativeValueNotAccepted();
    error InvalidSchema();
    error SchemaInactive();
    error DataTooLong();
    error InvalidCardHash();
    error InvalidVersion();
    error CardAlreadyPublished();
    error UnknownCard();
    error CardAlreadyRevoked();

    event RegistryConfigured(address indexed initialOwner, uint256 upgradeDelay);
    event UpgradeProposed(address indexed implementation, uint256 effectiveAt);
    event UpgradeCancelled(address indexed implementation);
    event SchemaSet(bytes32 indexed schemaId, bool active, string uri, uint64 addedAt);
    event CardPublished(
        address indexed owner, bytes32 indexed cardHash, uint64 version,
        bytes32 indexed schemaId, bytes metadata
    );
    event CardRevoked(address indexed owner, bytes32 indexed cardHash);
    event CardsRevokedBefore(address indexed owner, uint64 minValidVersion);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @notice Initialize proxy administration and its fixed upgrade delay (2 days..30 days).
    /// @param initialOwner Nonzero administrator, distinct from individual card publishers.
    /// @param upgradeDelay_ Timelock duration in seconds.
    function initialize(address initialOwner, uint256 upgradeDelay_) external initializer {
        if (upgradeDelay_ < MIN_UPGRADE_DELAY || upgradeDelay_ > MAX_UPGRADE_DELAY) revert InvalidDelay();
        __Ownable_init(initialOwner);
        __Ownable2Step_init();
        __UUPSUpgradeable_init();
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

    /// @notice Create or update a schema; disabling it only blocks future publication.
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

    /// @notice Publish a new hash in the caller's namespace, superseding its previous current card.
    /// @dev Hashes cannot be reused by the same publisher, even after revocation. A different
    ///      wallet publishing the same hash does not alter this wallet's record. Metadata is
    ///      publisher-supplied opaque data; the registry does not verify its contents.
    function publishCard(bytes32 cardHash, uint64 version, bytes32 schemaId, bytes calldata metadata) external {
        if (cardHash == bytes32(0)) revert InvalidCardHash();
        if (!schemas[schemaId].active) revert SchemaInactive();
        if (metadata.length > MAX_METADATA_BYTES) revert DataTooLong();
        if (_cards[msg.sender][cardHash].version != 0) revert CardAlreadyPublished();
        uint64 previousVersion = _cards[msg.sender][_currentCardHash[msg.sender]].version;
        if (version <= previousVersion || version < minValidVersion[msg.sender]) revert InvalidVersion();
        _cards[msg.sender][cardHash] = CardRecord({
            version: version,
            publishedAt: uint64(block.timestamp),
            schemaId: schemaId,
            revoked: false,
            metadata: metadata
        });
        _currentCardHash[msg.sender] = cardHash;
        emit CardPublished(msg.sender, cardHash, version, schemaId, metadata);
    }

    /// @notice Permanently revoke a hash previously published by the caller.
    /// @dev Repeated revocation reverts rather than emitting a misleading duplicate event.
    function revokeCard(bytes32 cardHash) external {
        CardRecord storage r = _cards[msg.sender][cardHash];
        if (r.version == 0) revert UnknownCard();
        if (r.revoked) revert CardAlreadyRevoked();
        r.revoked = true;
        emit CardRevoked(msg.sender, cardHash);
    }

    /// @notice Permanently revoke versions strictly below version; the floor can only increase.
    /// @dev This can also invalidate the current card. A card at the floor remains valid.
    function revokeAllBefore(uint64 version) external {
        if (version <= minValidVersion[msg.sender]) revert InvalidVersion();
        minValidVersion[msg.sender] = version;
        emit CardsRevokedBefore(msg.sender, version);
    }

    /// @notice Return status, with explicit/floor revocation taking precedence over supersession.
    /// @dev Schema deactivation is not retroactive revocation of a publisher's records.
    function statusOf(address account, bytes32 cardHash) public view returns (CardStatus) {
        CardRecord storage r = _cards[account][cardHash];
        if (r.version == 0) return CardStatus.Unknown;
        if (r.revoked || r.version < minValidVersion[account]) return CardStatus.Revoked;
        if (_currentCardHash[account] == cardHash) return CardStatus.Current;
        return CardStatus.Superseded;
    }

    /// @notice Return the latest published card, even if revoked; unknown wallets return zeros.
    /// @dev revoked includes both explicit revocation and the wallet's version floor.
    function currentCard(address account) external view returns (
        bytes32 hash, uint64 version, uint64 publishedAt, bytes32 schemaId, bool revoked
    ) {
        hash = _currentCardHash[account];
        CardRecord storage r = _cards[account][hash];
        return (hash, r.version, r.publishedAt, r.schemaId,
            r.version != 0 && (r.revoked || r.version < minValidVersion[account]));
    }

    /// @notice Return a stored record, including metadata and its explicit revocation bit.
    /// @dev Use statusOf to include floor revocation and supersession; unknown hashes return zeros.
    function cardRecord(address account, bytes32 cardHash) external view returns (CardRecord memory) {
        return _cards[account][cardHash];
    }

    /// @notice Version of this registry's record representation, not an individual card's version.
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
