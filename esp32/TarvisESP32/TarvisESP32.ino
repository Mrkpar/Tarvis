#define ENABLE_USER_AUTH
#define ENABLE_FIRESTORE

#include <WiFi.h>
#include <FirebaseClient.h>
#include "ExampleFunctions.h"
#include "secrets.h"

UserAuth user_auth(
    FIREBASE_API_KEY,
    FIREBASE_USER,
    FIREBASE_PASSWORD,
    3000
);

FirebaseApp app;

SSL_CLIENT ssl_client;

using AsyncClient = AsyncClientClass;
AsyncClient aClient(ssl_client);

Firestore::Documents Docs;

AsyncResult firestoreResult;
QueryOptions queryOptions;

unsigned long dataMillis = 0;

void processData(AsyncResult &aResult);

void setup()
{
    Serial.begin(115200);
    delay(1000);

    Serial.println();
    Serial.println("================================");
    Serial.println("       TARVIS ESP32");
    Serial.println("================================");

    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

    Serial.print("Connecting to Wi-Fi");

    while (WiFi.status() != WL_CONNECTED)
    {
        Serial.print(".");
        delay(300);
    }

    Serial.println();
    Serial.println("Wi-Fi connected!");

    Serial.print("IP address: ");
    Serial.println(WiFi.localIP());

    Serial.println();
    Serial.println("Initializing Firebase...");

    set_ssl_client_insecure_and_buffer(ssl_client);

    initializeApp(
        aClient,
        app,
        getAuth(user_auth),
        auth_debug_print,
        "authTask"
    );

    app.getApp<Firestore::Documents>(Docs);

    Serial.println("Firebase initialization started.");
}

void loop()
{
    app.loop();

    if (app.ready() &&
        (millis() - dataMillis > 10000 || dataMillis == 0))
    {
        dataMillis = millis();

        Serial.println();
        Serial.println("Reading commands/latest...");

        StructuredQuery query;
query.from(CollectionSelector("commands", false));

FieldFilter fieldFilter;
Values::StringValue pendingValue("pending");
Values::Value val(pendingValue);
fieldFilter.field(FieldReference("status"))
           .op(FieldFilterOperator::EQUAL)
           .value(val);

query.where(Filter(fieldFilter));
query.limit(1);

queryOptions.structuredQuery(query);

Docs.runQuery(
    aClient,
    Firestore::Parent(FIREBASE_PROJECT),
    "",
    queryOptions,
    processData,
    "getCommand"
);
    }

    processData(firestoreResult);
}

void processData(AsyncResult &aResult)
{
    if (!aResult.isResult())
        return;

    if (aResult.isEvent())
    {
        Firebase.printf(
            "Event task: %s, msg: %s, code: %d\n",
            aResult.uid().c_str(),
            aResult.eventLog().message().c_str(),
            aResult.eventLog().code()
        );
    }

    if (aResult.isDebug())
    {
        Firebase.printf(
            "Debug task: %s, msg: %s\n",
            aResult.uid().c_str(),
            aResult.debug().c_str()
        );
    }

    if (aResult.isError())
    {
        Firebase.printf(
            "Error task: %s, msg: %s, code: %d\n",
            aResult.uid().c_str(),
            aResult.error().message().c_str(),
            aResult.error().code()
        );
    }

    if (aResult.available())
    {
        Firebase.printf(
            "Firestore response: %s\n",
            aResult.c_str()
        );
    }
}
