// Discord login, gamertag linking (via the Xbox account linked in Discord), balances and admin tools.
import { getStore, process } from "../../cloudflare/src/lib/compat.js";
import crypto from "node:crypto";
import { RATES, gtKey, everyone, update, resolve, adjust, transfer, label } from "../lib/wallet.mjs";
import { CMDS } from "../lib/commands.mjs";
import { getAdm, getServerInfo, setServerControl, restartServer } from "../lib/nitrado.mjs";
import { loadHeatmap } from "../lib/heatmap.mjs";
import { createFactionAccess, syncFaction, renameFactionAccess, deleteFactionAccess, syncUserFactions, discordConfigured, summary } from "../lib/faction-discord.mjs";
import { createBounty, editBounty, cancelBounty, removeBounty, reviewClaim, expireDue } from "../lib/bounties.mjs";
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const sign = (v, KEY) => crypto.createHmac("sha256", KEY).update(v).digest("base64url");
const ck = (n, v, age) => `${n}=${v}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;
const cookie = (req, n) => (req.headers.get("cookie") || "").match(new RegExp("(?:^|; )" + n + "=([^;]+)"))?.[1];
const go = (loc, ...c) => { const h = new Headers({ location: loc }); c.forEach(x => h.append("set-cookie", x)); return new Response(null, { status: 302, headers: h }) };
function who(req, KEY) {
  const [p, g] = (cookie(req, "s") || "").split("."); if (!p || !g) return null;
  const e = sign(p, KEY); if (g.length !== e.length || !crypto.timingSafeEqual(Buffer.from(g), Buffer.from(e))) return null;
  try { const o = JSON.parse(Buffer.from(p, "base64url")); return o.exp > Date.now() ? o.id : null } catch { return null }
}

export default async req => {
  const { DISCORD_CLIENT_ID: CID, DISCORD_CLIENT_SECRET: SEC, SESSION_SECRET: KEY, ADMIN_IDS = "" } = process.env;
  const admins = new Set(ADMIN_IDS.split(",").map(s => s.trim()).filter(Boolean));
  const requestUrl = new URL(req.url);
  const path = requestUrl.pathname;
  const base = requestUrl.origin;
  // The faction directory is public: visitors do not need Discord login to view it.
  if (path === "/api/factions" && req.method === "GET") {
    const fs = getStore("factions"), list = (await fs.list({ prefix: "f/" })).blobs, factions = [];
    for (const item of list) { const f = await fs.get(item.key, { type: "json" }); if (f) factions.push({ id:f.id, name:f.name, description:f.description, leader:f.leader, members:f.members, flagData:f.flagData, updated:f.updated, hasDiscord:!!f.discord?.roleId }); }
    factions.sort((a,b)=>a.name.localeCompare(b.name));
    return json({ factions });
  }
  if (path === "/api/status") {
    // Reads the live server's settings and health so setup problems show up as facts. Secrets are never printed.
    const e = process.env, has = k => !!(e[k] || "").trim(), ids = ADMIN_IDS.split(",").map(x => x.trim()).filter(Boolean);
    const you = KEY ? who(req, KEY) : null, isAdmin = !!you && ids.includes(you);
    const out = {
      version: "v13",
      settings: Object.fromEntries(["DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "SESSION_SECRET", "DISCORD_PUBLIC_KEY", "DISCORD_BOT_TOKEN", "DISCORD_GUILD_ID", "NITRADO_TOKEN", "SERVICE_ID", "ADM_DIR", "DISCORD_WEBHOOK_FACTIONS"].map(k => [k, has(k) ? "set" : "MISSING"])),
      publicKeyLength: (e.DISCORD_PUBLIC_KEY || "").trim().length + " (should be 64)",
      adminIds: { count: ids.length, allLookValid: ids.every(x => /^\d{17,20}$/.test(x)), badOnes: ids.filter(x => !/^\d{17,20}$/.test(x)).length },
      you: you ? { discordId: you, isAdmin } : "not logged in on this browser",
      siteAddress: new URL(req.url).origin,
      expectedRedirect: new URL(req.url).origin + "/api/auth/callback",
    };
    if (isAdmin) {
      const st = getStore("wallet");
      try { out.players = (await st.list({ prefix: "u/" })).blobs.length; out.linkedGamertags = (await st.list({ prefix: "gt/" })).blobs.length } catch (x) { out.storage = "error: " + x.message }
      try { const s = await st.get("state", { type: "json" }); out.lastEarnRun = s ? { minutesAgo: Math.round((Date.now() - s.last) / 60000), logFile: s.file, killsSeen: s.kills } : "never ran yet" } catch (x) { out.lastEarnRun = "error: " + x.message }
      try {
        const a = await getAdm(), PL = /Player "([^"]*)"\s*\(id=([^\s)]*)/, on = new Map();
        for (const line of a.text.split(/\r?\n/)) { const i = line.indexOf("|"); if (i < 0) continue; const b = line.slice(i + 1), m = b.match(PL); if (/ is connected/.test(b) && m) on.set(m[2], m[1]); else if (/has been disconnected/.test(b) && m) on.delete(m[2]) }
        let linked = 0; for (const n of on.values()) if (await st.get(gtKey(n), { type: "json" })) linked++;
        out.nitrado = { ok: true, logFile: a.name, lines: a.text.split(/\r?\n/).length, playersOnlineNow: on.size, ofThemLinked: linked, recentLogFiles: a.recent, firstLogLine: (a.text.split(/\r?\n/).find(l => l.trim()) || "").slice(0, 120) };
      } catch (x) { out.nitrado = { ok: false, error: x.message } }
      try {
        const t = await (await fetch("https://discord.com/api/v10/oauth2/token", { method: "POST", headers: { authorization: "Basic " + Buffer.from(CID + ":" + SEC).toString("base64"), "content-type": "application/x-www-form-urlencoded" }, body: "grant_type=client_credentials&scope=applications.commands.update" })).json();
        const r = t.access_token ? await fetch(`https://discord.com/api/v10/applications/${CID}/commands`, { headers: { authorization: "Bearer " + t.access_token } }) : null;
        out.discordCommandsRegistered = r?.ok ? (await r.json()).map(c => "/" + c.name) : "could not read (" + (r ? r.status : "Discord refused the client ID/secret") + ")";
      } catch (x) { out.discordCommandsRegistered = "error: " + x.message }
    }
    return new Response(JSON.stringify(out, null, 2), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  }
  if (!KEY || !CID || !SEC) return json({ error: "Discord login is not set up yet" }, 503);
  const u = new URL(req.url), st = getStore("wallet"), redirect = u.origin + "/api/auth/callback";

  if (path === "/api/auth/login") {
    const state = crypto.randomBytes(16).toString("hex");
    const q = new URLSearchParams({ client_id: CID, response_type: "code", scope: "identify connections", redirect_uri: redirect, state });
    return go("https://discord.com/oauth2/authorize?" + q, ck("os", state, 600));
  }
  if (path === "/api/auth/logout") return go("/?tab=wallet", ck("s", "", 0));
  if (path === "/api/auth/callback") {
    const fail = go("/?tab=wallet&login=failed", ck("os", "", 0)), code = u.searchParams.get("code");
    if (!code || !cookie(req, "os") || cookie(req, "os") !== u.searchParams.get("state")) return fail;
    const t = await (await fetch("https://discord.com/api/oauth2/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: CID, client_secret: SEC, grant_type: "authorization_code", code, redirect_uri: redirect }) })).json();
    if (!t.access_token) return fail;
    const H = { authorization: "Bearer " + t.access_token };
    const me = await (await fetch("https://discord.com/api/users/@me", { headers: H })).json();
    const cons = await (await fetch("https://discord.com/api/users/@me/connections", { headers: H })).json();
    if (!me.id) return fail;
    const xbs = [...new Set((Array.isArray(cons) ? cons.filter(c => c.type === "xbox" && c.verified !== false) : []).map(c => c.name))];
    const same = (a, b) => a.toLowerCase() === b.toLowerCase(), old = (await st.get("u/" + me.id, { type: "json" })) || null, prev = old ? (old.gts || (old.gamertag ? [old.gamertag] : [])) : [], keep = []; let conflict = false;
    for (const g of xbs) {
      if (keep.length >= RATES.maxAccounts) break;
      const owner = await st.get(gtKey(g), { type: "json" });
      if (!owner || owner === me.id) { keep.push(g); await st.setJSON(gtKey(g), me.id); continue }
      // a verified Xbox link beats someone else's typed-in claim
      const ou = await st.get("u/" + owner, { type: "json" });
      if (ou && (ou.typed || []).some(t => same(t, g))) {
        await update(st, "u/" + owner, x => { x.gts = (x.gts || []).filter(t => !same(t, g)); x.typed = (x.typed || []).filter(t => !same(t, g)) });
        keep.push(g); await st.setJSON(gtKey(g), me.id);
      } else conflict = true;
    }
    const typed = [];
    for (const t of (old?.typed || [])) if (keep.length + typed.length < RATES.maxAccounts && !keep.some(k => same(k, t)) && (await st.get(gtKey(t), { type: "json" })) === me.id) typed.push(t);
    const all = [...keep, ...typed];
    for (const g of prev) if (!all.some(k => same(k, g)) && (await st.get(gtKey(g), { type: "json" })) === me.id) await st.delete(gtKey(g));
    const link = all.length ? (conflict ? "partial" : "ok") : (conflict ? "conflict" : "none"), name = me.global_name || me.username;
    if (old) await update(st, "u/" + me.id, u => { u.name = name; u.gts = all; u.typed = typed; u.link = link; delete u.gamertag });
    else await st.setJSON("u/" + me.id, { id: me.id, name, gts: all, typed, link, balance: 0, ledger: [], joined: Date.now() });
    const p = Buffer.from(JSON.stringify({ id: me.id, exp: Date.now() + 30 * 864e5 })).toString("base64url");
    try { await syncUserFactions(me.id); } catch (e) { console.error("faction role sync failed", e.message); }
    return go("/?tab=wallet", ck("s", p + "." + sign(p, KEY), 30 * 86400), ck("os", "", 0));
  }
  if (path === "/api/top") {
    const top = (await everyone(st)).filter(x => x.gts?.length && x.balance > 0).sort((a, b) => b.balance - a.balance).slice(0, 10).map(x => ({ gamertag: label(x), balance: x.balance }));
    return json({ top, rates: RATES });
  }
  const id = who(req, KEY);
  const body = async () => req.method !== "GET" && req.method !== "HEAD" ? await req.json().catch(() => ({})) : {};
  if (path === "/api/bounties" && req.method === "GET") {
    const bs = getStore("bounties"), bList = (await bs.list({prefix:"b/"})).blobs, cList = (await bs.list({prefix:"c/"})).blobs, items=[];
    for (const x of bList) { const b=await bs.get(x.key,{type:"json"}); if(b) items.push(b); }
    const claims=[]; if(id) for(const x of cList){const c=await bs.get(x.key,{type:"json"}); if(c?.discordId===id) claims.push(c)}
    await expireDue(bs, items);
    return json({bounties:items.sort((a,b)=>b.created-a.created),claims:claims.sort((a,b)=>b.created-a.created)});
  }
  if (path === "/api/bounty-claim" && req.method === "POST") {
    if(!id) return json({error:"Log in with Discord first."},401);
    const bs=getStore("bounties"), b=await body(), bountyId=String(b.bountyId||"").toUpperCase(), item=await bs.get("b/"+bountyId,{type:"json"});
    if(item) await expireDue(bs,[item]);
    if(!item||item.status!=="active") return json({error:"That bounty is no longer active."},404);
    const user=await st.get("u/"+id,{type:"json"}), gts=user?.gts||[]; if(!gts.length) return json({error:"Link your gamertag in the Wallet first."},400);
    const evidence=String(b.evidence||"").trim().slice(0,700); if(evidence.length<8) return json({error:"Add evidence details or a link (at least 8 characters)."},400);
    const idClaim=crypto.randomBytes(3).toString("hex").toUpperCase(), claim={id:idClaim,bountyId,gamertag:gts[0],discordId:id,evidence,status:"pending",created:Date.now()};
    await bs.setJSON("c/"+idClaim,claim); return json({ok:true,claimId:idClaim});
  }
  if (path === "/api/me") {
    const x = id && await st.get("u/" + id, { type: "json" });
    return json({ user: x ? { name: x.name, gamertags: x.gts || (x.gamertag ? [x.gamertag] : []), typed: x.typed || [], link: x.link, balance: x.balance || 0, ledger: x.ledger || [], admin: admins.has(id) } : null });
  }
  if (path === "/api/pay" && req.method === "POST") {
    if (!id) return json({ error: "Log in first" }, 401);
    const b = await body(), to = await resolve(st, b.who), amt = Math.trunc(Number(b.amount) || 0);
    if (!to) return json({ error: "No linked player found with that gamertag" }, 404);
    if (amt < 1) return json({ error: "Enter an amount of at least 1" }, 400);
    try { return json(await transfer(st, id, to, amt)) } catch (e) { return json({ error: e.message }, 400) }
  }
  const same = (a, b) => a.toLowerCase() === b.toLowerCase(), strip = (x, g) => { x.gts = (x.gts || []).filter(t => !same(t, g)); x.typed = (x.typed || []).filter(t => !same(t, g)) };
  if (path === "/api/link" && req.method === "POST") {
    if (!id) return json({ error: "Log in first" }, 401);
    const g = String((await body()).gamertag || "").trim().replace(/\s+/g, " ");
    if (!/^[A-Za-z0-9 #_.-]{1,20}$/.test(g)) return json({ error: "That doesn't look like a gamertag (letters, numbers and spaces only)" }, 400);
    const x = await st.get("u/" + id, { type: "json" });
    if (!x) return json({ error: "Log in again" }, 401);
    if ((x.gts || []).length >= RATES.maxAccounts) return json({ error: `You can only link ${RATES.maxAccounts} gamertags` }, 400);
    const w = await st.setJSON(gtKey(g), id, { onlyIfNew: true });
    if (w && w.modified === false) return json({ error: (await st.get(gtKey(g), { type: "json" })) === id ? "That gamertag is already linked to you" : "That gamertag is already linked to another Discord account. Ask an admin if it's yours." }, 409);
    try { await update(st, "u/" + id, u => { u.gts = [...(u.gts || []), g]; u.typed = [...(u.typed || []), g]; u.link = "ok" }) }
    catch (e) { await st.delete(gtKey(g)); return json({ error: e.message }, 400) }
    try { await syncUserFactions(id); } catch (e) { console.error("faction role sync failed", e.message); }
    return json({ ok: true });
  }
  if (path === "/api/unlink" && req.method === "POST") {
    if (!id) return json({ error: "Log in first" }, 401);
    const g = String((await body()).gamertag || "").trim();
    try {
      const x = await update(st, "u/" + id, u => { if (!(u.typed || []).some(t => same(t, g))) throw new Error("Only gamertags you typed in can be removed here. Xbox ones come from your Discord connections."); strip(u, g); return u });
      if ((await st.get(gtKey(g), { type: "json" })) === id) await st.delete(gtKey(g));
      try { await syncUserFactions(id); } catch (e) { console.error("faction role sync failed", e.message); }
      return json({ ok: true });
    } catch (e) { return json({ error: e.message }, 400) }
  }
  if (path.startsWith("/api/admin/")) {
    if (!id || !admins.has(id)) return json({ error: "Admins only" }, 403);
    // ---- Admin-only server tools: control switches, private heatmap, build history. Every change is written to an audit log.
    const audit = async (action, detail) => { const a = getStore("admin-audit"); await a.setJSON("a/" + String(Date.now()).padStart(15, "0") + "-" + crypto.randomBytes(2).toString("hex"), { at: Date.now(), by: id, action, detail }).catch(() => {}); };
    if (path === "/api/admin/server-control" && req.method === "GET") {
      const a = getStore("admin-audit"), keys = (await a.list({ prefix: "a/" })).blobs.map(x => x.key).sort().slice(-15).reverse(), log = [];
      for (const k of keys) { const v = await a.get(k, { type: "json" }); if (v) log.push(v); }
      try { return json({ ...(await getServerInfo()), audit: log }); } catch (e) { return json({ error: "Could not read the server from Nitrado: " + e.message, audit: log }, 502); }
    }
    if (path === "/api/admin/server-control" && req.method === "POST") {
      const b = await body();
      try {
        if (b.action === "restart") {
          if (b.confirm !== "RESTART") return json({ error: "Type RESTART to confirm." }, 400);
          await restartServer(b.message); await audit("restart", { message: String(b.message || "").slice(0, 100) });
          return json({ ok: true, message: "Restart requested. The server will be offline for a few minutes." });
        }
        const control = await setServerControl(String(b.key || ""), b.enabled === true);
        await audit("setting", { key: control.key, value: control.value });
        return json({ ok: true, control, restartNeeded: true, message: `${control.label} is now ${control.value ? "ON" : "OFF"}. Restart the server for it to take effect.` });
      } catch (e) { return json({ error: e.message }, 502); }
    }
    if (path === "/api/admin/heatmap" && req.method === "GET") return json(await loadHeatmap(getStore("heatmap"), Number(new URL(req.url).searchParams.get("days")) || 7));
    if (path === "/api/admin/builds" && req.method === "GET") {
      const log = await getStore("build-events").get("log", { type: "json" }) || { events: [] };
      return json({ events: [...log.events].reverse().slice(0, 300), lastScan: log.lastScan || null, lastFile: log.lastFile || null, total: log.events.length });
    }
    if (path === "/api/admin/base-pings" && req.method === "GET") {
      const baseStore = getStore("base-ping-config"), stateStore = getStore("base-ping-state"), factionStore = getStore("factions");
      const baseItems = (await baseStore.list({ prefix: "b/" })).blobs, bases = [];
      for (const item of baseItems) { const value = await baseStore.get(item.key, { type: "json" }); if (value) bases.push(value); }
      const factionItems = (await factionStore.list({ prefix: "f/" })).blobs, factions = [];
      for (const item of factionItems) { const value = await factionStore.get(item.key, { type: "json" }); if (value) factions.push({ id:value.id, name:value.name, members:value.members || [], leader:value.leader || "", discordChannel:value.discord?.channelName || null }); }
      factions.sort((a,b)=>a.name.localeCompare(b.name)); bases.sort((a,b)=>a.name.localeCompare(b.name));
      const token = (process.env.DISCORD_BOT_TOKEN || "").trim(), guildId = (process.env.DISCORD_GUILD_ID || "").trim();
      let channels = [], discordError = "";
      if (!token || !guildId) discordError = "Add DISCORD_BOT_TOKEN and DISCORD_GUILD_ID to Netlify environment variables to load your server's channels.";
      else {
        const response = await fetch(`https://discord.com/api/v10/guilds/${guildId}/channels`, { headers:{ Authorization:`Bot ${token}` } });
        if (!response.ok) discordError = `Discord channel lookup failed (${response.status}). Check the bot token, server ID and View Channels permission.`;
        else channels = (await response.json()).filter(c => [0,5].includes(c.type)).map(c => ({ id:c.id, name:c.name, parent_id:c.parent_id || null })).sort((a,b)=>a.name.localeCompare(b.name));
      }
      const monitor = await stateStore.get("state", { type:"json" }) || {};
      return json({ bases, factions, channels, discordConnected:!!token && !!guildId && !discordError, discordError, monitor:{ lastScan:monitor.lastScan || null, lastSnapshot:monitor.lastSnapshot || null, lastError:monitor.lastError || null }, history:(monitor.history || []).slice(-30).reverse() });
    }
    if (path === "/api/admin/base-pings" && req.method === "POST") {
      const b = await req.json().catch(()=>({})), fs = getStore("factions"), store = getStore("base-ping-config");
      const name = String(b.name || "").trim().slice(0,48), factionId = String(b.factionId || ""), channelIn = String(b.channelId || "");
      const x = Number(b.x), z = Number(b.z), radius = Number(b.radius);
      if (!name || !factionId || (channelIn && !/^\d{17,20}$/.test(channelIn)) || !Number.isFinite(x) || !Number.isFinite(z) || x < 0 || z < 0 || x > 15360 || z > 15360 || !Number.isFinite(radius) || radius < 25 || radius > 3000) return json({error:"Enter a base name, faction, map X/Z coordinates and a radius between 25m and 3,000m."},400);
      const faction = await fs.get("f/"+factionId,{type:"json"}); if(!faction) return json({error:"Choose an existing faction."},400);
      let channelId = channelIn, channelName = "", useFactionChannel = false;
      if (!channelId) {
        // No channel picked: alerts go to the faction's own private channel.
        if (!faction.discord?.channelId) return json({error:"That faction has no private Discord channel yet. Create one on the Factions page (Discord access button), or choose a channel."},400);
        channelId = faction.discord.channelId; channelName = faction.discord.channelName; useFactionChannel = true;
      } else {
        const token=(process.env.DISCORD_BOT_TOKEN||"").trim(), guildId=(process.env.DISCORD_GUILD_ID||"").trim(); if(!token||!guildId) return json({error:"Discord bot connection is not configured. Add DISCORD_BOT_TOKEN and DISCORD_GUILD_ID as Worker secrets."},503);
        const channelResponse=await fetch(`https://discord.com/api/v10/channels/${channelId}`,{headers:{Authorization:`Bot ${token}`}});
        if(!channelResponse.ok) return json({error:`Discord could not verify that channel (${channelResponse.status}). Make sure the bot can view it.`},400);
        const channel=await channelResponse.json(); if(channel.guild_id!==guildId || ![0,5].includes(channel.type)) return json({error:"Select a text or announcement channel from your connected Discord server."},400);
        channelName = channel.name;
      }
      const id=crypto.randomBytes(7).toString("hex"), base={id,name,factionId,factionName:faction.name,x,z,radius,channelId,channelName,useFactionChannel,enabled:true,created:Date.now(),updated:Date.now()};
      await store.setJSON("b/"+id,base); return json({ok:true,base});
    }
    if (path.startsWith("/api/admin/base-pings/") && req.method === "PUT") {
      const baseId=decodeURIComponent(path.split("/").pop()), store=getStore("base-ping-config"), b=await req.json().catch(()=>({})), old=await store.get("b/"+baseId,{type:"json"});
      if(!old) return json({error:"Base ping not found."},404);
      const fs=getStore("factions"), faction=await fs.get("f/"+String(b.factionId||old.factionId),{type:"json"}); if(!faction) return json({error:"Choose an existing faction."},400);
      const name=String(b.name??old.name).trim().slice(0,48), x=Number(b.x??old.x), z=Number(b.z??old.z), radius=Number(b.radius??old.radius);
      if(!name||![x,z,radius].every(Number.isFinite)||x<0||z<0||x>15360||z>15360||radius<25||radius>3000) return json({error:"Check the base name, X/Z coordinates and 25–3,000m radius."},400);
      let channelId=old.channelId, channelName=old.channelName, useFactionChannel=old.useFactionChannel===true;
      const wantsFaction = b.channelId === "" || b.useFactionChannel === true, explicit = b.channelId != null && b.channelId !== "" && b.channelId !== old.channelId;
      if (wantsFaction || (useFactionChannel && !explicit)) {
        if (!faction.discord?.channelId) return json({error:"That faction has no private Discord channel yet. Create one on the Factions page, or choose a channel."},400);
        channelId=faction.discord.channelId; channelName=faction.discord.channelName; useFactionChannel=true;
      } else if (explicit) {
        channelId=String(b.channelId); if(!/^\d{17,20}$/.test(channelId)) return json({error:"That is not a valid Discord channel."},400);
        const token=(process.env.DISCORD_BOT_TOKEN||"").trim(),guildId=(process.env.DISCORD_GUILD_ID||"").trim(); if(!token||!guildId) return json({error:"Discord bot connection is not configured."},503);
        const cr=await fetch(`https://discord.com/api/v10/channels/${channelId}`,{headers:{Authorization:`Bot ${token}`}}); if(!cr.ok) return json({error:`Discord channel check failed (${cr.status}).`},400); const ch=await cr.json(); if(ch.guild_id!==guildId||![0,5].includes(ch.type)) return json({error:"Choose a text channel from the connected Discord server."},400);
        channelName=ch.name; useFactionChannel=false;
      }
      const next={...old,name,factionId:faction.id,factionName:faction.name,x,z,radius,channelId,channelName,useFactionChannel,enabled:b.enabled!==false,updated:Date.now()}; await store.setJSON("b/"+baseId,next); return json({ok:true,base:next});
    }
    if (path.startsWith("/api/admin/base-pings/") && req.method === "DELETE") {
      const baseId=decodeURIComponent(path.split("/").pop()), store=getStore("base-ping-config"), old=await store.get("b/"+baseId,{type:"json"}); if(!old) return json({error:"Base ping not found."},404); await store.delete("b/"+baseId); return json({ok:true});
    }
    if (path === "/api/admin/base-pings/test" && req.method === "POST") {
      const b=await req.json().catch(()=>({})), idc=String(b.channelId||""), token=(process.env.DISCORD_BOT_TOKEN||"").trim(), guildId=(process.env.DISCORD_GUILD_ID||"").trim();
      if(!token||!guildId||!/^\d{17,20}$/.test(idc)) return json({error:"Discord bot token, server ID and a valid channel are required."},503);
      const check=await fetch(`https://discord.com/api/v10/channels/${idc}`,{headers:{Authorization:`Bot ${token}`}}); if(!check.ok) return json({error:`Discord could not verify that channel (${check.status}).`},400); const channel=await check.json(); if(channel.guild_id!==guildId||![0,5].includes(channel.type)) return json({error:"That channel is not a text channel in the connected Discord server."},400);
      const r=await fetch(`https://discord.com/api/v10/channels/${idc}/messages`,{method:"POST",headers:{Authorization:`Bot ${token}`,"content-type":"application/json"},body:JSON.stringify({content:"📡 **AuthenticZ Base Ping test** — this channel is connected and ready to receive base intrusion alerts.",allowed_mentions:{parse:[]}})});
      if(!r.ok) return json({error:`Discord could not send to that channel (${r.status}). Check View Channel and Send Messages permissions.`},502); return json({ok:true,message:"Test message sent."});
    }
    if (path === "/api/admin/factions" && req.method === "POST") {
      const b = await req.json().catch(() => ({})), fs = getStore("factions"), hook = (process.env.DISCORD_WEBHOOK_FACTIONS || "").trim();
      if (!hook) return json({ error: "Set DISCORD_WEBHOOK_FACTIONS in Netlify environment variables first." }, 503);
      const name = String(b.name || "").trim().slice(0, 48), leader = String(b.leader || "").trim().slice(0, 32), description = String(b.description || "").trim().slice(0, 240);
      const members = [...new Set((Array.isArray(b.members) ? b.members : String(b.members || "").split(/\r?\n|,/)).map(x=>String(x).trim().slice(0,32)).filter(Boolean))].slice(0,40);
      const flagData = String(b.flagData || "");
      if (!name || !leader || !members.length) return json({ error: "Enter a faction name, leader and at least one member." }, 400);
      if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(flagData) || flagData.length > 1800000) return json({ error: "Choose a PNG, JPG or WebP flag image smaller than about 1.3 MB." }, 400);
      const id = crypto.randomBytes(6).toString("hex"), f = { id, name, leader, description, members, flagData, created:Date.now(), updated:Date.now(), discordMessageId:null };
      const bytes = Buffer.from(flagData.split(",")[1], "base64"), mime = flagData.slice(5, flagData.indexOf(";")), ext = mime === "image/jpeg" ? "jpg" : mime.split("/")[1];
      const embed = { title: `🛡️ ${name}`, description: [description, `**Leader:** ${leader}`, `**Members (${members.length}):**\n${members.map(x=>`• ${x}`).join("\n")}`].filter(Boolean).join("\n\n"), color: 0xb35cff, image:{url:`attachment://flag.${ext}`}, footer:{text:"AuthenticZ Factions"} };
      const form = new FormData(); form.append("payload_json", JSON.stringify({username:"AuthenticZ Factions",avatar_url:`${base}/logo.png`,embeds:[embed],allowed_mentions:{parse:[]}})); form.append("files[0]",new Blob([bytes],{type:mime}),`flag.${ext}`);
      const sent = await fetch(hook + (hook.includes("?") ? "&" : "?") + "wait=true", {method:"POST",body:form});
      const posted = await sent.json().catch(()=>({})); if (!sent.ok || !posted.id) return json({error:`Discord post failed (${sent.status}). Check the faction webhook and try again.`},502);
      f.discordMessageId = posted.id;
      let extra = "";
      if (b.createDiscordAccess !== false && discordConfigured()) {
        try { f.discord = await createFactionAccess(name); const r = await syncFaction(f); extra = ` Private channel #${f.discord.channelName} created${summary(r) ? " — " + summary(r) : ""}.`; }
        catch (e) { extra = ` The faction was created but its private Discord channel was not: ${e.message} You can retry with the Discord access button.`; }
      } else if (b.createDiscordAccess !== false) extra = " No private channel was made because DISCORD_BOT_TOKEN, DISCORD_GUILD_ID and DISCORD_CLIENT_ID are not all set.";
      await fs.setJSON("f/"+id,f); return json({ok:true,faction:{id,name},message:"Faction created and posted to Discord."+extra});
    }
    if (/^\/api\/admin\/factions\/[^/]+\/discord$/.test(path) && req.method === "POST") {
      const idf = path.split("/")[4], fs = getStore("factions"), f = await fs.get("f/"+idf,{type:"json"});
      if (!f) return json({error:"Faction not found."},404);
      if (!discordConfigured()) return json({error:"Set DISCORD_BOT_TOKEN, DISCORD_GUILD_ID and DISCORD_CLIENT_ID as Worker secrets first."},503);
      try {
        const created = !f.discord?.roleId; if (created) f.discord = await createFactionAccess(f.name);
        const r = await syncFaction(f); await fs.setJSON("f/"+idf,f);
        return json({ok:true,message:(created?`Created private channel #${f.discord.channelName}. `:`Resynced #${f.discord.channelName}. `)+(summary(r)||"Everyone already has access.")});
      } catch (e) { return json({error:e.message},502); }
    }
    if (path.startsWith("/api/admin/factions/") && req.method === "PUT") {
      const idf = path.split("/").pop(), fs = getStore("factions"), f = await fs.get("f/"+idf,{type:"json"}), hook=(process.env.DISCORD_WEBHOOK_FACTIONS||"").trim();
      if (!f) return json({error:"Faction not found."},404); if(!hook) return json({error:"Set DISCORD_WEBHOOK_FACTIONS in Netlify environment variables first."},503); if(!f.discordMessageId) return json({error:"This faction has no linked Discord message yet. Delete and recreate it after setting the faction webhook."},409);
      const b=await req.json().catch(()=>({})), name=String(b.name||"").trim().slice(0,48), leader=String(b.leader||"").trim().slice(0,32), description=String(b.description||"").trim().slice(0,240), members=[...new Set((Array.isArray(b.members)?b.members:String(b.members||"").split(/\r?\n|,/)).map(x=>String(x).trim().slice(0,32)).filter(Boolean))].slice(0,40), flagData=String(b.flagData||f.flagData||"");
      if(!name||!leader||!members.length) return json({error:"Enter a faction name, leader and at least one member."},400);
      if(!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(flagData)||flagData.length>1800000) return json({error:"Choose a PNG, JPG or WebP flag image smaller than about 1.3 MB."},400);
      const bytes=Buffer.from(flagData.split(",")[1],"base64"), mime=flagData.slice(5,flagData.indexOf(";")), ext=mime==="image/jpeg"?"jpg":mime.split("/")[1];
      const embed={title:`🛡️ ${name}`,description:[description,`**Leader:** ${leader}`,`**Members (${members.length}):**\n${members.map(x=>`• ${x}`).join("\n")}`].filter(Boolean).join("\n\n"),color:0xb35cff,image:{url:`attachment://flag.${ext}`},footer:{text:"AuthenticZ Factions"}};
      const form=new FormData(); form.append("payload_json",JSON.stringify({username:"AuthenticZ Factions",avatar_url:`${base}/logo.png`,embeds:[embed],attachments:[{id:0,filename:`flag.${ext}`}],allowed_mentions:{parse:[]}})); form.append("files[0]",new Blob([bytes],{type:mime}),`flag.${ext}`);
      const changed=await fetch(`${hook.replace(/\/$/,"")}/messages/${f.discordMessageId}`,{method:"PATCH",body:form}); if(!changed.ok) return json({error:`Discord update failed (${changed.status}); website faction was not changed.`},502);
      const renamed = name !== f.name; Object.assign(f,{name,leader,description,members,flagData,updated:Date.now()});
      let extra = "";
      if (f.discord?.roleId && discordConfigured()) { try { if (renamed) await renameFactionAccess(f); const r = await syncFaction(f); if (summary(r)) extra = " Discord access: " + summary(r) + "."; } catch (e) { extra = " Discord access could not be updated: " + e.message; } }
      await fs.setJSON("f/"+idf,f); return json({ok:true,message:"Faction updated. Its existing Discord post was edited."+extra});
    }
    if (path.startsWith("/api/admin/factions/") && req.method === "DELETE") {
      const idf=path.split("/").pop(),fs=getStore("factions"),f=await fs.get("f/"+idf,{type:"json"}),hook=(process.env.DISCORD_WEBHOOK_FACTIONS||"").trim();
      if(!f) return json({error:"Faction not found."},404); if(!hook) return json({error:"Set DISCORD_WEBHOOK_FACTIONS in Netlify environment variables first."},503); if(!f.discordMessageId) return json({error:"This faction has no linked Discord message yet."},409);
      const removed=await fetch(`${hook.replace(/\/$/,"")}/messages/${f.discordMessageId}`,{method:"DELETE"}); if(!removed.ok&&removed.status!==404) return json({error:`Discord delete failed (${removed.status}); faction was not removed.`},502);
      try { await deleteFactionAccess(f); } catch (e) { console.error("faction channel cleanup failed", e.message); }
      await fs.delete("f/"+idf); return json({ok:true,message:"Faction, its Discord post, private channel and role were removed."});
    }
    if (path === "/api/admin/bounties" && req.method === "GET") {
      const bs = getStore("bounties"), items = [], claims = [], payouts = [];
      for (const x of (await bs.list({ prefix: "b/" })).blobs) { const v = await bs.get(x.key, { type: "json" }); if (v) items.push(v) }
      await expireDue(bs, items);
      for (const x of (await bs.list({ prefix: "c/" })).blobs) { const v = await bs.get(x.key, { type: "json" }); if (v) claims.push(v) }
      for (const x of (await bs.list({ prefix: "payout/" })).blobs) { const v = await bs.get(x.key, { type: "json" }); if (v) payouts.push({ claimId: x.key.split("/").pop(), ...v }) }
      return json({ bounties: items.sort((a, b) => b.created - a.created), claims: claims.sort((a, b) => b.created - a.created), payouts: payouts.sort((a, b) => b.t - a.t) });
    }
    if (path.startsWith("/api/admin/bounties")) {
      const bs = getStore("bounties"), rest = path.slice("/api/admin/bounties".length).split("/").filter(Boolean), bid = (rest[0] || "").toUpperCase();
      try {
        if (!rest.length && req.method === "POST") return json({ ok: true, bounty: await createBounty(bs, id, await body()) });
        if (rest.length === 1 && req.method === "PUT") return json({ ok: true, bounty: await editBounty(bs, id, bid, await body()) });
        if (rest.length === 1 && req.method === "DELETE") { await removeBounty(bs, id, bid); return json({ ok: true }) }
        if (rest.length === 2 && rest[1] === "cancel" && req.method === "POST") return json({ ok: true, bounty: await cancelBounty(bs, id, bid, String((await body()).reason || "").slice(0, 200)) });
      } catch (e) { return json({ error: e.message }, e.code || 400) }
    }
    if (path.startsWith("/api/admin/bounty-claims/") && path.endsWith("/review") && req.method === "POST") {
      const cid = path.split("/")[4].toUpperCase();
      try { return json({ ok: true, ...(await reviewClaim(getStore("bounties"), st, id, cid, String((await body()).decision || ""))) }) }
      catch (e) { return json({ error: e.message }, e.code || 400) }
    }
    if (path === "/api/admin/adjust") {
      const b = await body(), uid = await resolve(st, b.who);
      if (!uid) return json({ error: "No linked player found for that gamertag or ID" }, 404);
      try { const x = await adjust(st, uid, Math.trunc(Number(b.amount) || 0), String(b.note || "").slice(0, 60)); return json({ name: label(x), balance: x.balance || 0 }) }
      catch (e) { return json({ error: e.message }, 400) }
    }
    if (path === "/api/admin/unlink") {
      const g = String((await body()).who || "").trim(), owner = g && await st.get(gtKey(g), { type: "json" });
      if (!owner) return json({ error: "That gamertag isn't linked to anyone" }, 404);
      try { await update(st, "u/" + owner, u => strip(u, g)) } catch {}
      await st.delete(gtKey(g));
      try { await syncUserFactions(owner); } catch (e) { console.error("faction role sync failed", e.message); }
      return json({ ok: true });
    }
    if (path === "/api/admin/register") {
      const t = await (await fetch("https://discord.com/api/v10/oauth2/token", { method: "POST", headers: { authorization: "Basic " + Buffer.from(CID + ":" + SEC).toString("base64"), "content-type": "application/x-www-form-urlencoded" }, body: "grant_type=client_credentials&scope=applications.commands.update" })).json();
      if (!t.access_token) return json({ error: "Discord refused the login (check client ID and secret)" }, 502);
      const r = await fetch(`https://discord.com/api/v10/applications/${CID}/commands`, { method: "PUT", headers: { authorization: "Bearer " + t.access_token, "content-type": "application/json" }, body: JSON.stringify(CMDS) });
      return r.ok ? json({ ok: true, names: (await r.json()).map(c => c.name) }) : json({ error: "Discord error " + r.status }, 502);
    }
  }
  return json({ error: "Not found" }, 404);
};
export const config = { path: ["/api/status", "/api/bounties", "/api/bounty-claim", "/api/me", "/api/top", "/api/factions", "/api/pay", "/api/link", "/api/unlink", "/api/auth/*", "/api/admin/*"] };
