import { installCardAssistant } from "./card-assistant.ts";
import { installSsoCapture } from "./sso-capture.ts";
import { installLoginAssistant } from "./login-assistant.ts";

installSsoCapture();
installLoginAssistant();
installCardAssistant();
