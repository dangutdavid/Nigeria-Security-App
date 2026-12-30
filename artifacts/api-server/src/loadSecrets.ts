// Imported first by every entry point: modules read their settings when
// they load, so the secrets read from files must be in place before then.
import { loadSecretFiles } from "./lib/secretFiles";

loadSecretFiles();
