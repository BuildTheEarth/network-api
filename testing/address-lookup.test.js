import assert from "node:assert/strict";
import express from "express";
import Joi from "joi";
import { once } from "node:events";
import { test } from "node:test";
import Network, { AddressLookupError, AddressType } from "../dist/struct/core/network.js";
import { initRoutes as initPostWarpRoutes } from "../dist/routes/teams/POST_Warp.js";
import { initRoutes as initPutWarpRoutes } from "../dist/routes/teams/PUT_Warp.js";

const addressLookup = (fetchImplementation) => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImplementation;

    return () => {
        globalThis.fetch = originalFetch;
    };
};

const createResponse = (body, status = 200, contentType = "application/json") => new Response(contentType == null ? new TextEncoder().encode(body) : body, {
    status,
    headers: contentType == null ? {} : { "content-type": contentType },
});

test("address lookup returns display_name from a JSON response", async (t) => {
    t.after(addressLookup(async () => createResponse(JSON.stringify({ display_name: "Paris, France" }))));

    const address = await Network.prototype.getAddressFromCoordinates.call({}, 48.8566, 2.3522, AddressType.CITY);

    assert.equal(address, "Paris, France");
});

test("custom addresses do not make a Nominatim request", async (t) => {
    t.after(addressLookup(async () => {
        assert.fail("fetch should not be called for a custom address");
    }));

    const address = await Network.prototype.getAddressFromCoordinates.call({}, 0, 0, AddressType.CUSTOM);

    assert.equal(address, "Unknown");
});

test("address lookup reports bounded upstream details for an HTTP error", async (t) => {
    t.after(addressLookup(async () => createResponse("x".repeat(700), 503, "text/html")));

    await assert.rejects(
        Network.prototype.getAddressFromCoordinates.call({}, 0, 0, AddressType.CITY),
        (error) => {
            assert.ok(error instanceof AddressLookupError);
            assert.equal(error.reason, "http_error");
            assert.equal(error.status, 503);
            assert.equal(error.contentType, "text/html");
            assert.equal(error.bodyExcerpt.length, 500);
            return true;
        },
    );
});

test("address lookup rejects a successful XML response without parsing it as JSON", async (t) => {
    t.after(addressLookup(async () => createResponse("<?xml version=\"1.0\"?><error/>", 200, "application/xml")));

    await assert.rejects(
        Network.prototype.getAddressFromCoordinates.call({}, 0, 0, AddressType.CITY),
        (error) => {
            assert.ok(error instanceof AddressLookupError);
            assert.equal(error.reason, "unexpected_content_type");
            assert.equal(error.status, 200);
            assert.match(error.bodyExcerpt, /^<\?xml/);
            return true;
        },
    );
});

test("address lookup rejects a response without a content type", async (t) => {
    t.after(addressLookup(async () => createResponse(JSON.stringify({ display_name: "Paris, France" }), 200, null)));

    await assert.rejects(
        Network.prototype.getAddressFromCoordinates.call({}, 0, 0, AddressType.CITY),
        (error) => {
            assert.ok(error instanceof AddressLookupError);
            assert.equal(error.reason, "unexpected_content_type");
            assert.equal(error.contentType, null);
            return true;
        },
    );
});

test("address lookup reports malformed JSON and missing display_name", async (t) => {
    t.after(addressLookup(async () => createResponse("{invalid json")));
    await assert.rejects(
        Network.prototype.getAddressFromCoordinates.call({}, 0, 0, AddressType.CITY),
        (error) => error instanceof AddressLookupError && error.reason === "invalid_json",
    );

    globalThis.fetch = async () => createResponse(JSON.stringify({ address: "Paris" }));
    await assert.rejects(
        Network.prototype.getAddressFromCoordinates.call({}, 0, 0, AddressType.CITY),
        (error) => error instanceof AddressLookupError && error.reason === "missing_display_name",
    );
});

test("address lookup reports fetch failures", async (t) => {
    t.after(addressLookup(async () => {
        throw new Error("connection reset");
    }));

    await assert.rejects(
        Network.prototype.getAddressFromCoordinates.call({}, 0, 0, AddressType.CITY),
        (error) => {
            assert.ok(error instanceof AddressLookupError);
            assert.equal(error.reason, "network_error");
            assert.equal(error.status, null);
            return true;
        },
    );
});

const postBody = {
    name: "Test warp",
    countryCode: "FRA",
    countryCodeType: "cca3",
    worldName: "world",
    lat: 48.8566,
    lon: 2.3522,
    y: 64,
    yaw: 0,
    pitch: 0,
    isHighlight: false,
};

const putBody = { id: "warp-id" };

async function requestWarp(method, body, operation) {
    const app = express();
    app.use(express.json());
    const router = express.Router();
    const buildTeam = {
        createWarp: operation,
        updateWarp: operation,
        getWarps: async () => [{
            ID: "warp-id",
            WarpGroupID: null,
            Name: "Test warp",
            CountryCode: "FRA",
            Address: null,
            Material: null,
            WorldName: "world",
            Latitude: 48.8566,
            Longitude: 2.3522,
            Height: 64,
            Yaw: 0,
            Pitch: 0,
            IsHighlight: false,
        }],
    };
    const network = {
        validateAPIKey: async () => true,
        getBuildTeam: async () => buildTeam,
    };

    if (method === "POST")
        await initPostWarpRoutes(router, Joi, network);
    else
        await initPutWarpRoutes(router, Joi, network);

    app.use(router);
    app.use((error, req, res, next) => {
        res.status(500).json({ success: false, error: error.message });
    });

    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address();

    try {
        const response = await fetch(`http://127.0.0.1:${port}/api/teams/test-key/warps`, {
            method,
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
        });
        return { status: response.status, body: await response.json() };
    } finally {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
    }
}

test("POST warp returns Nominatim diagnostics to the caller", async () => {
    const error = new AddressLookupError("Nominatim returned an HTTP error", {
        reason: "http_error",
        status: 503,
        contentType: "text/html",
        bodyExcerpt: "upstream unavailable",
    });

    const result = await requestWarp("POST", postBody, async () => { throw error; });

    assert.equal(result.status, 502);
    assert.equal(result.body.success, false);
    assert.equal(result.body.error, "Unable to resolve warp address");
    assert.deepEqual(result.body.details, {
        reason: "http_error",
        status: 503,
        contentType: "text/html",
        bodyExcerpt: "upstream unavailable",
    });
});

test("PUT warp returns Nominatim diagnostics to the caller", async () => {
    const error = new AddressLookupError("Nominatim returned an HTTP error", {
        reason: "http_error",
        status: 503,
        contentType: "text/html",
        bodyExcerpt: "upstream unavailable",
    });

    const result = await requestWarp("PUT", putBody, async () => { throw error; });

    assert.equal(result.status, 502);
    assert.equal(result.body.details.status, 503);
});

test("POST and PUT warp success responses remain unchanged", async () => {
    const postResult = await requestWarp("POST", postBody, async () => true);
    const putResult = await requestWarp("PUT", putBody, async () => true);

    assert.deepEqual(postResult, { status: 200, body: { success: true } });
    assert.deepEqual(putResult, { status: 200, body: { success: true } });
});

test("unrelated warp errors reach Express error middleware", async () => {
    const result = await requestWarp("POST", postBody, async () => {
        throw new Error("database failure");
    });

    assert.deepEqual(result, { status: 500, body: { success: false, error: "database failure" } });
});