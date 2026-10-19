/*
 * Tarvis Huawei Lite Wearable page prototype.
 *
 * Adapted to the API shape used by Huawei's public Lite Wearable Wear Engine
 * sample. This source is a starting point, not yet a runnable signed app:
 * the Wear Engine SDK, project config, phone companion package name and
 * certificate fingerprint must be configured locally before testing.
 *
 * Safety: the watch only sends a request to the paired phone. The phone-side
 * companion must validate authentication and command permissions before it
 * forwards anything to Tarvis. Do not treat a successful Wear Engine send as
 * proof that the gate moved.
 */
import {
    Builder, Message, P2pClient
} from '../wearenginesdk/wearengine';
import {
    PHONE_APP_FINGERPRINT,
    PHONE_APP_PACKAGE_NAME
} from '../../constants/constants.js';

const p2pClient = new P2pClient();
const builderClient = new Builder();
const messageClient = new Message();

export default {
    data: {
        gateStatus: 'Status unavailable',
        feedback: 'Connecting to phone…',
        busy: false
    },

    onInit() {
        p2pClient.setPeerPkgName(PHONE_APP_PACKAGE_NAME);
        p2pClient.setPeerFingerPrint(PHONE_APP_FINGERPRINT);
        this.registerPhoneMessages();
        this.pingPhone();
    },

    registerPhoneMessages() {
        const page = this;
        p2pClient.registerReceiver({
            onSuccess: function () {
                page.feedback = 'Phone messaging ready';
            },
            onFailure: function () {
                page.feedback = 'Could not register phone messaging';
            },
            onReceiveMessage: function (received) {
                if (!received || received.isFileType) return;

                let payload = received.data;
                try {
                    if (typeof payload === 'string') payload = JSON.parse(payload);
                } catch (_) {
                    page.feedback = 'Received an unreadable reply';
                    return;
                }

                if (!payload || typeof payload !== 'object') {
                    page.feedback = 'Received an unknown reply';
                    return;
                }

                if (payload.type === 'gate-status') {
                    page.gateStatus = String(payload.status || 'Unknown');
                    page.feedback = 'Status updated';
                    page.busy = false;
                    return;
                }

                if (payload.type === 'gate-command-result') {
                    page.feedback = payload.ok
                        ? String(payload.message || 'Tarvis confirmed the request')
                        : String(payload.message || 'Command failed');
                    if (payload.status) page.gateStatus = String(payload.status);
                    page.busy = false;
                }
            }
        });
    },

    pingPhone() {
        this.sendPayload({
            type: 'ping',
            source: 'tarvis-huawei-watch'
        }, 'Checking phone connection…');
    },

    openGate() {
        this.sendGateCommand('open');
    },

    closeGate() {
        this.sendGateCommand('close');
    },

    partialOpen() {
        this.sendGateCommand('partial-open');
    },

    sendGateCommand(action) {
        if (this.busy) {
            this.feedback = 'Please wait for the current request';
            return;
        }

        this.busy = true;
        this.sendPayload({
            type: 'gate-command',
            action: action,
            requestId: String(Date.now())
        }, 'Sending ' + action + ' request…');
    },

    sendPayload(payload, feedback) {
        this.feedback = feedback;
        builderClient.setDescription(JSON.stringify(payload));
        messageClient.builder = builderClient;

        const page = this;
        p2pClient.send(messageClient, {
            onSuccess: function () {
                // This only means the message transport accepted the send.
                // A separate gate-command-result message must confirm outcome.
                page.feedback = 'Message sent; waiting for phone/Tarvis…';
            },
            onFailure: function () {
                page.feedback = 'Phone unavailable; request not confirmed';
                page.busy = false;
            },
            onSendResult: function (result) {
                console.info('Wear Engine send result: ' + JSON.stringify(result));
            }
        });
    }
};