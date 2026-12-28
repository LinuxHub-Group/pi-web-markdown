// Register every contract in one process so the isolated Cargo build in
// fixture.mjs is shared even when no CARGO_TARGET_DIR cache was configured.
import './contract.test.mjs';
import './attachments.test.mjs';
import './purge.test.mjs';
import './cross-volume.test.mjs';
