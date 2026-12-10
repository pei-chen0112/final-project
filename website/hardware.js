// Pure protocol helpers; no Firebase credentials, GPIO access or browser globals.
export const DEVICE_STALE_MS = 30000;
export const COMMAND_WAIT_MS = 25000;
export const COMMAND_TTL_MS = 30000;

export function milliseconds(value) {
    return typeof value === 'number' ? value : value?.toMillis?.() ?? 0;
}

export function deviceView(data, { now = Date.now(), cached = false } = {}) {
    const lastSeen = milliseconds(data?.lastSeen);
    const age = now - lastSeen;
    const online = !!data && !cached && data.online === true && lastSeen > 0 && age >= -5000 && age <= DEVICE_STALE_MS;
    const locked = data?.lockedSwitch;
    const unlocked = data?.unlockedSwitch;
    let lock = 'unknown';
    if (typeof locked === 'boolean' && typeof unlocked === 'boolean') {
        if (locked && unlocked) lock = 'fault';
        else if (locked) lock = 'locked';
        else if (unlocked) lock = 'unlocked';
        else if (['locking', 'unlocking'].includes(data.motion)) lock = data.motion;
    }
    return { online, lastSeen, lock, locked, unlocked,
        light: typeof data?.lightOn === 'boolean' ? data.lightOn : null,
        dark: typeof data?.dark === 'boolean' ? data.dark : null,
        mode: data?.lightMode === 'auto' ? 'auto' : data?.lightMode === 'manual' ? 'manual' : 'unknown' };
}

// A cached write, a motor command, and an actual completed rental are different states.
export function requestOutcome(data, expected) {
    if (data.requestId !== expected.requestId || data.uid !== expected.uid ||
        data.studentId !== expected.studentId || data.bikeId !== expected.bikeId ||
        (expected.kind === 'return' && data.rideId !== expected.rideId)) {
        throw new Error('response_mismatch');
    }
    if (data.status === 'failed') return { type: 'failed', reason: data.reason };
    const terminal = expected.kind === 'unlock' ? 'unlocked' : 'returned';
    if (data.status === terminal) {
        const committed = expected.kind === 'unlock' ? data.rentalCommitted : data.returnCommitted;
        if (data.lockConfirmed !== true || committed !== true) throw new Error('missing_confirmation');
        return { type: 'success', data };
    }
    return { type: 'pending', status: data.status };
}

// subscribe callback uses Firestore onSnapshot(ref, {includeMetadataChanges:true}, next, error).
export function waitForResult({ subscribe, expected, isCurrent, onProgress = () => {}, timeoutMs = COMMAND_WAIT_MS }) {
    return new Promise((resolve, reject) => {
        let done = false;
        let unsubscribe;
        const finish = (error, result) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            unsubscribe?.();
            error ? reject(error) : resolve(result);
        };
        const timer = setTimeout(() => finish(new Error('result_unknown')), timeoutMs);
        try {
            unsubscribe = subscribe(snapshot => {
                if (!isCurrent()) return finish(new Error('account_changed'));
                if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites || !snapshot.exists()) return;
                try {
                    const result = requestOutcome(snapshot.data(), expected);
                    if (result.type === 'pending') onProgress(result.status);
                    else finish(null, result);
                } catch (error) { finish(error); }
            }, error => finish(error));
            if (done) unsubscribe?.(); // Also handle synchronous test/adaptor callbacks.
        } catch (error) { finish(error); }
    });
}
