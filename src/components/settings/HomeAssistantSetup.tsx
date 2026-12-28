import { useState } from "react";
import { useLocale } from "../../hooks/useLocale";
import { bridgeConfig, readBridgeConfig, saveBridgeConfig } from "../../hooks/useHomeAssistantBridge";
import type { SettingsDetailNavigation } from "../Settings";
import { TextInput } from "../TextInput";
import { SettingsDialog } from "./SettingsDialog";

export function HomeAssistantSetup({ navigation, onAsking }: {
  navigation: SettingsDetailNavigation;
  onAsking: (asking: boolean, restoreFocus?: boolean) => void;
}) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [configured, setConfigured] = useState(() => !!readBridgeConfig());
  const close = () => { setOpen(false); setToken(""); onAsking(false, true); };
  const config = bridgeConfig({ url: url.trim(), token: token.trim() });
  return (
    <div className="device-list">
      <button type="button" className="btn tonal" data-settings-focus="ha-bridge" aria-haspopup="dialog"
        onClick={() => {
          if (!navigation.inputEnabled) return;
          const saved = readBridgeConfig();
          setUrl(saved?.url ?? "");
          setToken(saved?.token ?? "");
          setOpen(true);
          onAsking(true);
        }}>
        Home Assistant · {t(configured ? "ha.configured" : "ha.configure")}
      </button>
      {open && <SettingsDialog title="Home Assistant" inputEnabled={navigation.surfaceInputEnabled}
        onClose={close} onSave={() => { if (!config) return; saveBridgeConfig(config); setConfigured(true); close(); }}
        saveDisabled={!config}>
        <div className="form" data-ordered-form>
          <p>{t("ha.hint")}</p>
          <label htmlFor="ha-bridge-url">{t("ha.endpoint")}</label>
          <TextInput id="ha-bridge-url" data-settings-detail-first value={url} placeholder="ws://192.168.1.2:8766/" onChange={(event) => setUrl(event.target.value)} />
          <label htmlFor="ha-bridge-token">{t("ha.token")}</label>
          <TextInput id="ha-bridge-token" type="password" value={token} onChange={(event) => setToken(event.target.value)} />
          {configured && <button type="button" className="btn tonal" onClick={() => { saveBridgeConfig(null); setConfigured(false); close(); }}>{t("ha.disable")}</button>}
        </div>
      </SettingsDialog>}
    </div>
  );
}
