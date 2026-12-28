import Checkbox from "@/entrypoints/components/Checkbox.tsx";
import LoginStatus from "@/entrypoints/components/LoginStatus.tsx";
import HealthStatus from "@/entrypoints/components/HealthStatus.tsx";
import { useStorage, useStorageValue } from "@/entrypoints/hooks/useStorage.ts";
import { useOptionalAccess } from "@/entrypoints/hooks/useOptionalAccess.ts";
import { LOGIN_STATE_KEYS, LoginState } from "@/entrypoints/utils/loginState.ts";
import { Platforms } from "@/entrypoints/enums/platforms.ts";
import { STOVE_LOGIN_URL } from "@/entrypoints/utils/loginUrls.ts";

function StoveSettings() {
    const [stoveCheck, setStoveCheck] = useStorage<boolean>("stoveCheck", false);
    const stoveLoggedIn = useStorageValue<LoginState>(LOGIN_STATE_KEYS[Platforms.Stove]);
    const access = useOptionalAccess();
    const isStoveOn = access.isOn("stoveCheck", stoveCheck);

    return (
        <div className="platform-group">
            <Checkbox isName name="STOVE" checked={isStoveOn} onChange={e => access.setWithAccess("stoveCheck", e.target.checked, setStoveCheck)}
                      trailing={isStoveOn && <><HealthStatus platform={Platforms.Stove}/><LoginStatus state={stoveLoggedIn} loginUrl={STOVE_LOGIN_URL} platform={Platforms.Stove}/></>}/>
        </div>
    );
}

export default StoveSettings;
