const crypto = require("crypto");

const COOKIE_NAME = "pe_admin_session";
const LEGACY_COOKIE_NAME = "__Host-pe_admin_session";
const SESSION_TTL_SECONDS = 8 * 60 * 60;
const ADMIN_PASSWORD_MIN_LENGTH = 12;
const ADMIN_SESSION_SECRET_MIN_LENGTH = 64;
const CLERK_API_VERSION = "2026-08-20";

function sendHeaders(res) {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
}

function getCookie(req, name) {
    const raw = String(req.headers.cookie || "");
    for (const part of raw.split(";")) {
        const index = part.indexOf("=");
        if (index < 0) continue;
        if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
    }
    return "";
}

function hasValidAdminSession(req) {
    const password = process.env.ADMIN_PASSWORD || "";
    const secret = process.env.ADMIN_SESSION_SECRET || "";
    if (password.length < ADMIN_PASSWORD_MIN_LENGTH ||
        secret.length < ADMIN_SESSION_SECRET_MIN_LENGTH) return false;

    const token = getCookie(req, COOKIE_NAME) || getCookie(req, LEGACY_COOKIE_NAME);
    const parts = token.split(".");
    if (parts.length !== 2 || !/^\d{13}$/.test(parts[0])) return false;

    const expectedSignature = crypto
        .createHmac("sha256", secret)
        .update(parts[0])
        .digest("base64url");

    const expected = Buffer.from(expectedSignature);
    const received = Buffer.from(parts[1]);
    if (expected.length !== received.length ||
        !crypto.timingSafeEqual(expected, received)) return false;

    const issuedAt = Number(parts[0]);
    const age = Date.now() - issuedAt;
    return Number.isSafeInteger(issuedAt) &&
        age >= -60000 &&
        age <= SESSION_TTL_SECONDS * 1000;
}

function isSameOrigin(req) {
    const origin = req.headers.origin;
    const host = String(req.headers["x-forwarded-host"] || req.headers.host || "")
        .split(",")[0].trim().toLowerCase();
    if (!origin || !host) return false;
    try {
        const parsed = new URL(origin);
        return parsed.host.toLowerCase() === host &&
            (parsed.protocol === "https:" ||
                (parsed.protocol === "http:" &&
                    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")));
    } catch {
        return false;
    }
}

function readBody(req) {
    if (req.body && typeof req.body === "object") return req.body;
    if (typeof req.body === "string") {
        try {
            const parsed = JSON.parse(req.body);
            return parsed && typeof parsed === "object" ? parsed : {};
        } catch {
            return {};
        }
    }
    return {};
}

function cleanText(value, maxLength) {
    return String(value == null ? "" : value).trim().slice(0, maxLength);
}

function validDate(value) {
    if (value === "" || value == null) return null;
    const text = String(value);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return undefined;
    const date = new Date(text + "T00:00:00.000Z");
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== text) {
        return undefined;
    }
    return text;
}

function getPrimaryEmail(user) {
    const list = Array.isArray(user.email_addresses) ? user.email_addresses : [];
    const primary = list.find(function (entry) {
        return entry.id === user.primary_email_address_id;
    });
    return (primary && primary.email_address) ||
        (list[0] && list[0].email_address) || "";
}

function publicUser(user) {
    const meta = user.public_metadata || {};
    const billing = user.private_metadata && user.private_metadata.pinakiEthosBilling
        ? user.private_metadata.pinakiEthosBilling
        : {};
    return {
        id: user.id,
        name: [user.first_name, user.last_name].filter(Boolean).join(" ") ||
            user.username || getPrimaryEmail(user).split("@")[0] || "Pinaki Ethos member",
        email: getPrimaryEmail(user),
        createdAt: user.created_at ? new Date(user.created_at).toISOString() : null,
        lastSignInAt: user.last_sign_in_at ? new Date(user.last_sign_in_at).toISOString() : null,
        imageUrl: user.image_url || "",
        banned: Boolean(user.banned),
        locked: Boolean(user.locked),
        subscription: meta.pinakiEthosSubscription || {},
        billing: {
            paymentStatus: billing.paymentStatus || "not_recorded",
            reference: billing.reference || "",
            note: billing.note || ""
        }
    };
}

async function clerkRequest(path, options) {
    const secret = process.env.CLERK_SECRET_KEY || "";
    const response = await fetch("https://api.clerk.com/v1" + path, {
        method: options && options.method ? options.method : "GET",
        headers: {
            "Authorization": "Bearer " + secret,
            "Content-Type": "application/json",
            "Clerk-API-Version": CLERK_API_VERSION
        },
        body: options && options.body ? JSON.stringify(options.body) : undefined
    });

    const raw = await response.text();
    let data = {};
    try { data = raw ? JSON.parse(raw) : {}; } catch { data = {}; }

    if (!response.ok) {
        const first = data && Array.isArray(data.errors) ? data.errors[0] : null;
        const message = first && (first.long_message || first.message)
            ? (first.long_message || first.message)
            : (data && data.message) || "Clerk could not complete the request.";
        const error = new Error(message);
        error.status = response.status;
        throw error;
    }
    return data;
}

function sendError(res, error) {
    const status = Number(error && error.status) || 500;
    const safeStatus = status >= 400 && status < 600 ? status : 500;
    return res.status(safeStatus).json({
        ok: false,
        error: safeStatus === 500
            ? "The member service could not complete the request. Check the Clerk connection."
            : String(error.message || "The request could not be completed.").slice(0, 260)
    });
}

module.exports = async function handler(req, res) {
    sendHeaders(res);

    if (!["GET", "PATCH", "POST"].includes(req.method)) {
        res.setHeader("Allow", "GET, PATCH, POST");
        return res.status(405).json({ ok: false, error: "Method not allowed." });
    }

    if (!hasValidAdminSession(req)) {
        return res.status(401).json({ ok: false, error: "Management session expired. Sign in again." });
    }

    if (req.method !== "GET" && !isSameOrigin(req)) {
        return res.status(403).json({ ok: false, error: "Request origin was not accepted." });
    }

    if (!process.env.CLERK_SECRET_KEY) {
        return res.status(503).json({
            ok: false,
            configured: false,
            error: "Member management is waiting for CLERK_SECRET_KEY in Vercel Production. Use the secret key for the Clerk instance shown on the sign-in page."
        });
    }

    try {
        if (req.method === "GET") {
            const url = new URL(req.url, "https://pinaki-ethos.vercel.app");
            const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 50));
            const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
            const query = cleanText(url.searchParams.get("q"), 100);
            let path = "/users?limit=" + limit + "&offset=" + offset + "&order_by=-created_at";
            if (query) path += "&query=" + encodeURIComponent(query);
            const users = await clerkRequest(path);
            const list = Array.isArray(users) ? users : [];
            return res.status(200).json({
                ok: true,
                users: list.map(publicUser),
                offset: offset,
                limit: limit,
                hasMore: list.length === limit
            });
        }

        const body = readBody(req);
        const userId = cleanText(body.userId, 128);
        if (!/^user_[A-Za-z0-9_-]+$/.test(userId)) {
            return res.status(400).json({ ok: false, error: "Choose a valid member account." });
        }

        if (req.method === "POST") {
            if (body.action !== "account" || typeof body.suspended !== "boolean") {
                return res.status(400).json({ ok: false, error: "Unsupported account action." });
            }
            const action = body.suspended ? "ban" : "unban";
            await clerkRequest("/users/" + encodeURIComponent(userId) + "/" + action, {
                method: "POST",
                body: {}
            });
            const updated = await clerkRequest("/users/" + encodeURIComponent(userId));
            return res.status(200).json({
                ok: true,
                message: body.suspended ? "Account access restricted." : "Account access restored.",
                user: publicUser(updated)
            });
        }

        const input = body.subscription || {};
        const billingInput = body.billing || {};
        const allowedPlans = ["Free", "Infinity", "Team / Collab", "Luxury", "Token-based"];
        const allowedStatuses = ["not_set", "active", "trial", "pending", "paused", "expired", "cancelled"];
        const allowedCycles = ["none", "monthly", "yearly", "lifetime"];
        const allowedPayments = ["not_recorded", "pending", "unverified", "verified", "refunded"];

        const plan = cleanText(input.plan, 40);
        const status = cleanText(input.status, 24);
        const billingCycle = cleanText(input.billingCycle, 16);
        const paymentStatus = cleanText(billingInput.paymentStatus, 24);

        if (!allowedPlans.includes(plan) ||
            !allowedStatuses.includes(status) ||
            !allowedCycles.includes(billingCycle) ||
            !allowedPayments.includes(paymentStatus)) {
            return res.status(400).json({ ok: false, error: "One of the selected plan or billing values is not supported." });
        }

        const startDate = validDate(input.startDate);
        const endDate = validDate(input.endDate);
        if (startDate === undefined || endDate === undefined) {
            return res.status(400).json({ ok: false, error: "Enter valid dates in YYYY-MM-DD format." });
        }
        if (startDate && endDate && endDate < startDate) {
            return res.status(400).json({ ok: false, error: "The end date cannot be earlier than the start date." });
        }

        const existing = await clerkRequest("/users/" + encodeURIComponent(userId));
        const currentPublic = existing.public_metadata || {};
        const currentPrivate = existing.private_metadata || {};
        const now = new Date().toISOString();

        const subscription = {
            plan: plan,
            status: status,
            billingCycle: billingCycle,
            startDate: startDate,
            endDate: endDate,
            updatedAt: now,
            updatedVia: "management_console"
        };
        const billing = {
            paymentStatus: paymentStatus,
            reference: cleanText(billingInput.reference, 120),
            note: cleanText(billingInput.note, 500),
            updatedAt: now
        };

        await clerkRequest("/users/" + encodeURIComponent(userId) + "/metadata", {
            method: "PATCH",
            body: {
                public_metadata: Object.assign({}, currentPublic, {
                    pinakiEthosSubscription: subscription
                }),
                private_metadata: Object.assign({}, currentPrivate, {
                    pinakiEthosBilling: billing
                })
            }
        });

        const updated = await clerkRequest("/users/" + encodeURIComponent(userId));
        return res.status(200).json({
            ok: true,
            message: "Member subscription record updated.",
            user: publicUser(updated)
        });
    } catch (error) {
        return sendError(res, error);
    }
};