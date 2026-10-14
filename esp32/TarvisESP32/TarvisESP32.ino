#define ENABLE_USER_AUTH
#define ENABLE_FIRESTORE
#define ENABLE_FIRESTORE_QUERY

#include <Arduino.h>
#include <WiFi.h>
#include <WebServer.h>
#include <WiFiClientSecure.h>
#include <FirebaseClient.h>

#include "secrets.h"

void connectWiFi()
{
    Serial.print("Connecting to WiFi");

    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

    while (WiFi.status() != WL_CONNECTED)
    {
        Serial.print(".");
        delay(500);
    }

    Serial.println();
    Serial.println("WiFi connected.");

    Serial.print("IP: ");
    Serial.println(WiFi.localIP());
}

UserAuth user_auth(
    FIREBASE_API_KEY,
    FIREBASE_USER,
    FIREBASE_PASSWORD
);

FirebaseApp app;
Firestore::Documents Docs;

WiFiClientSecure sslClient;
AsyncClientClass aClient(sslClient);
WebServer halServer(80);

#ifndef HAL_COMMAND_TOKEN
#error "Define HAL_COMMAND_TOKEN in secrets.h before compiling."
#endif

const int RELAY_SBS = 32;
const int RELAY_PAR = 33;
const int GATE_STATUS = 27;

const unsigned long RELAY_PULSE_MS = 500;
const unsigned long POLL_INTERVAL_MS = 10000;

unsigned long lastPoll = 0;

bool relayActive = false;

bool gateIsOpen = false;
bool lastGateStatus = false;
bool gateStatusInitialized = false;
bool gateStatusDocumentInitialized = false;

bool readGateIsOpen()
{
    return digitalRead(GATE_STATUS) == LOW;
}

void publishGateStatus()
{
    if (!app.ready())
    {
        return;
    }

    const String documentPath = "gateStatus/current";
    const String status = gateIsOpen ? "open" : "closed";

    if (!gateStatusDocumentInitialized)
    {
        Values::StringValue initialStatus(status);

        Document<Values::Value> initialDocument(
            "status",
            Values::Value(initialStatus)
        );

        Serial.println("Creating gate status document...");

        Docs.createDocument(
            aClient,
            Firestore::Parent(FIREBASE_PROJECT),
            documentPath,
            DocumentMask(),
            initialDocument
        );

        if (aClient.lastError().code() == 0)
        {
            Serial.println("Gate status document created.");
            gateStatusDocumentInitialized = true;
            return;
        }

        Serial.print("Gate status document already exists or create failed: ");
        Serial.println(aClient.lastError().message());

        gateStatusDocumentInitialized = true;
    }

    Values::StringValue statusValue(status);

    Document<Values::Value> document(
        "status",
        Values::Value(statusValue)
    );

    PatchDocumentOptions patchOptions(
        DocumentMask("status"),
        DocumentMask(),
        Precondition()
    );

    String response = Docs.patch(
        aClient,
        Firestore::Parent(
            FIREBASE_PROJECT,
            "(default)"
        ),
        documentPath,
        patchOptions,
        document
    );

    Serial.print("Gate status published: ");
    Serial.println(status);

    if (response.length() == 0)
    {
        Serial.print("Gate status publish error: ");
        Serial.println(aClient.lastError().message());
    }
}

void updateGateStatus()
{
    bool currentGateIsOpen = readGateIsOpen();

    if (!gateStatusInitialized)
    {
        gateIsOpen = currentGateIsOpen;
        lastGateStatus = currentGateIsOpen;
        gateStatusInitialized = true;

        Serial.print("Initial gate status: ");

        if (gateIsOpen)
        {
            Serial.println("OPEN");
        }
        else
        {
            Serial.println("CLOSED");
        }

        publishGateStatus();
        return;
    }

    if (currentGateIsOpen != lastGateStatus)
    {
        lastGateStatus = currentGateIsOpen;
        gateIsOpen = currentGateIsOpen;

        Serial.print("Gate status changed: ");

        if (gateIsOpen)
        {
            Serial.println("OPEN");
        }
        else
        {
            Serial.println("CLOSED");
        }

        publishGateStatus();
    }
}

bool pulseRelay(int relayPin)
{
    if (relayActive)
    {
        Serial.println(
            "SAFETY: Relay already active. Command blocked."
        );

        return false;
    }

    digitalWrite(RELAY_SBS, LOW);
    digitalWrite(RELAY_PAR, LOW);

    relayActive = true;

    Serial.print("Activating relay GPIO ");
    Serial.println(relayPin);

    digitalWrite(relayPin, HIGH);

    delay(RELAY_PULSE_MS);

    digitalWrite(relayPin, LOW);

    digitalWrite(RELAY_SBS, LOW);
    digitalWrite(RELAY_PAR, LOW);

    relayActive = false;

    Serial.println("Relay pulse complete.");

    return true;
}


void handleHalCommand()
{
    if (!halServer.hasHeader("X-Tarvis-Token") ||
        halServer.header("X-Tarvis-Token") != String(HAL_COMMAND_TOKEN))
    {
        halServer.send(401, "application/json", "{\"success\":false,\"error\":\"Unauthorized\"}");
        return;
    }

    if (!halServer.hasArg("plain"))
    {
        halServer.send(400, "application/json", "{\"success\":false,\"error\":\"Missing command body\"}");
        return;
    }

    String action = halServer.arg("plain");
    action.trim();

    int relayPin = -1;
    if (action == "gate")
    {
        relayPin = RELAY_SBS;
    }
    else if (action == "partial")
    {
        relayPin = RELAY_PAR;
    }
    else
    {
        halServer.send(400, "application/json", "{\"success\":false,\"error\":\"Unsupported gate command\"}");
        return;
    }

    if (!pulseRelay(relayPin))
    {
        halServer.send(409, "application/json", "{\"success\":false,\"error\":\"Relay is busy\"}");
        return;
    }

    // Give the opener a moment to react before refreshing the physical status.
    delay(500);
    updateGateStatus();
    publishGateStatus();

    Serial.print("Direct HTTP command completed: ");
    Serial.println(action);
    halServer.send(200, "application/json", "{\"success\":true,\"direct\":true}");
}

void processData(AsyncResult &aResult)
{
    if (aResult.isEvent())
    {
        Serial.printf(
            "Firebase event: %s
",
            aResult.eventLog().message().c_str()
        );
    }

    if (aResult.isDebug())
    {
        Serial.printf(
            "Firebase debug: %s
",
            aResult.debug().c_str()
        );
    }

    if (aResult.isError())
    {
        Serial.printf(
            "Firebase error: %s
",
            aResult.error().message().c_str()
        );
    }
}

bool markCommandCompleted(
    const String &documentPath
)
{
    Serial.print("Marking command completed: ");
    Serial.println(documentPath);

    Values::StringValue statusValue("completed");

    Document<Values::Value> document(
        "status",
        Values::Value(statusValue)
    );

    PatchDocumentOptions patchOptions(
        DocumentMask("status"),
        DocumentMask(),
        Precondition()
    );

    String response = Docs.patch(
        aClient,
        Firestore::Parent(
            FIREBASE_PROJECT,
            "(default)"
        ),
        documentPath,
        patchOptions,
        document
    );

    Serial.print("Patch response: ");
    Serial.println(response);

    return response.length() > 0;
}

void checkCommands()
{
    Serial.println();
    Serial.println("Checking Firestore commands...");

    FirestoreQuery::StructuredQuery query;

    FirestoreQuery::CollectionSelector collection(
        "commands",
        false
    );

    query.from(collection);

    FirestoreQuery::FieldReference statusField("status");

    FirestoreQuery::FieldFilter statusFilter;
    statusFilter.field(statusField);
    statusFilter.op(
        FirestoreQuery::FieldFilterOperator::EQUAL
    );
    statusFilter.value(
        Values::Value(
            Values::StringValue("pending")
        )
    );

    FirestoreQuery::Filter filter(statusFilter);
    query.where(filter);
    query.limit(1);

    QueryOptions options;
    options.structuredQuery(query);

    unsigned long queryStart = millis();

    String response = Docs.runQuery(
        aClient,
        Firestore::Parent(
            FIREBASE_PROJECT,
            "(default)"
        ),
        "",
        options
    );

    unsigned long queryDuration = millis() - queryStart;

    Serial.print("Firestore query took: ");
    Serial.print(queryDuration);
    Serial.println(" ms");

    Serial.print("RunQuery response: ");
    Serial.println(response);

    if (response.length() == 0)
    {
        Serial.println("No response from Firestore.");
        return;
    }

    int documentIndex = response.indexOf("\"document\"");

    if (documentIndex < 0)
    {
        Serial.println("No pending commands found.");
        return;
    }

    int nameIndex = response.indexOf("\"name\"", documentIndex);

    if (nameIndex < 0)
    {
        Serial.println("Could not find command document name.");
        return;
    }

    int colonIndex = response.indexOf(':', nameIndex);
    int quoteStart = response.indexOf('"', colonIndex + 1);
    int quoteEnd = response.indexOf('"', quoteStart + 1);

    if (quoteStart < 0 || quoteEnd < 0)
    {
        Serial.println("Could not parse document name.");
        return;
    }

    String fullDocumentName =
        response.substring(quoteStart + 1, quoteEnd);

    Serial.print("Document: ");
    Serial.println(fullDocumentName);

    int documentsPath = fullDocumentName.indexOf("/documents/");

    if (documentsPath < 0)
    {
        Serial.println("Invalid Firestore document path.");
        return;
    }

    String documentPath =
        fullDocumentName.substring(documentsPath + 11);

    Serial.print("Document path: ");
    Serial.println(documentPath);

    int actionIndex = response.indexOf(
        "\"action\"",
        documentIndex
    );

    if (actionIndex < 0)
    {
        Serial.println("Command has no action.");
        return;
    }

    int stringValueIndex = response.indexOf(
        "\"stringValue\"",
        actionIndex
    );

    if (stringValueIndex < 0)
    {
        Serial.println("Could not find action stringValue.");
        return;
    }

    int valueColon = response.indexOf(
        ':',
        stringValueIndex
    );

    int actionQuoteStart = response.indexOf(
        '"',
        valueColon + 1
    );

    int actionQuoteEnd = response.indexOf(
        '"',
        actionQuoteStart + 1
    );

    if (actionQuoteStart < 0 || actionQuoteEnd < 0)
    {
        Serial.println("Could not parse action value.");
        return;
    }

    String action = response.substring(
        actionQuoteStart + 1,
        actionQuoteEnd
    );

    Serial.print("Command action: ");
    Serial.println(action);

    if (action == "gate")
    {
        Serial.println("Executing GATE command.");

        if (pulseRelay(RELAY_SBS))
        {
            delay(500);
            updateGateStatus();
            markCommandCompleted(documentPath);
        }

        return;
    }

    if (action == "partial")
    {
        Serial.println("Executing PARTIAL command.");

        if (pulseRelay(RELAY_PAR))
        {
            delay(500);
            markCommandCompleted(documentPath);
        }

        return;
    }

    Serial.print("Unknown command: ");
    Serial.println(action);
}

void setup()
{
    Serial.begin(115200);

    delay(1000);

    Serial.println();
    Serial.println("================================");
    Serial.println("        TARVIS HAL ESP32");
    Serial.println("================================");

    pinMode(RELAY_SBS, OUTPUT);
    pinMode(RELAY_PAR, OUTPUT);

    digitalWrite(RELAY_SBS, LOW);
    digitalWrite(RELAY_PAR, LOW);

    relayActive = false;

    pinMode(GATE_STATUS, INPUT_PULLUP);

    Serial.println(
        "Gate status input initialized on GPIO27."
    );

    updateGateStatus();

    connectWiFi();

    const char *headerKeys[] = {"X-Tarvis-Token"};
    halServer.collectHeaders(headerKeys, 1);
    halServer.on("/command", HTTP_POST, handleHalCommand);
    halServer.begin();
    Serial.println("HAL HTTP command endpoint ready on port 80.");

    Serial.println("Initializing Firebase...");

    sslClient.setInsecure();

    initializeApp(
        aClient,
        app,
        getAuth(user_auth),
        120000
    );

    Serial.println("initializeApp returned.");

    app.getApp<Firestore::Documents>(Docs);

    Serial.println("Firebase initialized.");

    // Publish the current physical gate state now that Firestore is ready.
    // This is required when the gate is already open/closed during boot;
    // updateGateStatus() runs once before Firebase initialization as well.
    publishGateStatus();

    Serial.println("HAL is ready.");
}

void loop()
{
    halServer.handleClient();
    app.loop();

    updateGateStatus();

    if (
        millis() - lastPoll >= POLL_INTERVAL_MS
    )
    {
        lastPoll = millis();

        if (app.ready())
        {
            publishGateStatus();
            checkCommands();
        }
        else
        {
            Serial.println(
                "Firebase app not ready yet."
            );
        }
    }

    delay(10);
}
