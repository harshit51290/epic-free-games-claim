import Checkbox from "@/entrypoints/components/Checkbox.tsx";
import LoginStatus from "@/entrypoints/components/LoginStatus.tsx";
import HealthStatus from "@/entrypoints/components/HealthStatus.tsx";
import { useStorage, useStorageValue } from "@/entrypoints/hooks/useStorage.ts";
import { useOptionalAccess } from "@/entrypoints/hooks/useOptionalAccess.ts";
import { LOGIN_STATE_KEYS, LoginState } from "@/entrypoints/utils/loginState.ts";
import { Platforms } from "@/entrypoints/enums/platforms.ts";
import { ITCHIO_LOGIN_URL } from "@/entrypoints/utils/loginUrls.ts";

function ItchIoSettings() {
    const [itchIoCheck, setItchIoCheck] = useStorage<boolean>("itchIoCheck", false);
    const itchIoLoggedIn = useStorageValue<LoginState>(LOGIN_STATE_KEYS[Platforms.ItchIo]);
    const access = useOptionalAccess();
    const isItchIoOn = access.isOn("itchIoCheck", itchIoCheck);

    return (
        <div className="platform-group">
            <Checkbox isName name="itch.io" checked={isItchIoOn} onChange={e => access.setWithAccess("itchIoCheck", e.target.checked, setItchIoCheck)}
                      trailing={isItchIoOn && <><HealthStatus platform={Platforms.ItchIo}/><LoginStatus state={itchIoLoggedIn} loginUrl={ITCHIO_LOGIN_URL} platform={Platforms.ItchIo}/></>}/>
        </div>
    );
}

export default ItchIoSettings;
