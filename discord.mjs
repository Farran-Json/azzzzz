// Discord slash commands: /usernamelink /usernameunlink /traderprices /tradesell /balance /pay /top /take /give + bounty commands. Set the app's "Interactions Endpoint URL" to https://YOURSITE/api/discord
import { getStore, process } from "../../cloudflare/src/lib/compat.js";
import crypto from "node:crypto";
import { money, label, everyone, adjust, transfer, update, gtKey, RATES } from "../lib/wallet.mjs";
import { traderGroups, itemLine, searchItems } from "../lib/trader.mjs";
import { CMDS } from "../lib/commands.mjs";
import { reviewClaim } from "../lib/bounties.mjs";
import { getServerInfo } from "../lib/nitrado.mjs";
import { getConfig, listPrefix, placeOrder, setOrderStatus, describeOrder } from "../lib/world-events.mjs";
import { syncFaction, syncUserFactions, refreshFactionPost, discordConfigured, summary, everyoneOf } from "../lib/faction-discord.mjs";
const reply = o => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
const say = (content, priv) => reply({ type: 4, data: { content, flags: priv ? 64 : 0 } });
export default async req => {
  const admins = new Set((process.env.ADMIN_IDS || "").split(",").map(s => s.trim()).filter(Boolean));
  const KEY = (process.env.DISCORD_PUBLIC_KEY || "").trim();
  if (req.method === "GET") return new Response("Discord endpoint is live (v15, commands in code: " + CMDS.map(c => c.name).join(", ") + "). Public key: " + (KEY.length === 64 ? "OK" : KEY ? `wrong length (${KEY.length}, should be 64)` : "MISSING"));
  const raw = await req.text(); let ok = false;
  try {
    const pub = crypto.createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(KEY, "hex")]), format: "der", type: "spki" });
    ok = crypto.verify(null, Buffer.from(req.headers.get("x-signature-timestamp") + raw), pub, Buffer.from(req.headers.get("x-signature-ed25519") || "", "hex"));
  } catch {}
  if (!ok) return new Response("bad signature", { status: 401 });
  const i = JSON.parse(raw);
  if (i.type === 1) return reply({ type: 1 });
  if (i.type === 4) {   // autocomplete: faction names as the player types
    const focus = (i.data.options || []).find(x => x.focused), q = String(focus?.value || "").toLowerCase(), fs = getStore("factions"), out = [];
    if (focus?.name === "faction") for (const item of (await fs.list({ prefix: "f/" })).blobs) { const f = await fs.get(item.key, { type: "json" }); if (f && f.name.toLowerCase().includes(q)) out.push({ name: f.name.slice(0, 100), value: f.id }); }
    return reply({ type: 8, data: { choices: out.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 25) } });
  }
  if (i.type !== 2) return say("Unsupported", true);
  const st = getStore("wallet"), bountyStore = getStore("bounties"), me = (i.member?.user || i.user).id, d = i.data, site = new URL(req.url).origin, admin = admins.has(me);
  const o = Object.fromEntries((d.options || []).map(x => [x.name, x.value]));
  const nope = "You haven't linked your gamertag yet. Type `/usernamelink` and enter your Xbox gamertag.";
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  try {
    if (d.name === "bounty-add") {
      if (!admin) return say("Staff only.", true);
      const target = String(o.gamertag || "").trim(), reward = Math.trunc(Number(o.reward) || 0), reason = String(o.reason || "").trim().slice(0, 160);
      if (!target || reward < 1 || !reason) return say("Please enter a target, positive reward and reason.", true);
      const id = crypto.randomBytes(3).toString("hex").toUpperCase(), item = { id, target, reward, reason, created: Date.now(), createdBy: me, status: "active" };
      await bountyStore.setJSON("b/" + id, item); return say(`✅ Bounty **${id}** created for **${target}** — **£${reward.toLocaleString("en-GB")}**\nReason: ${reason}\nWebsite: ${site}`);
    }
    if (d.name === "bounty-list") {
      const list = (await bountyStore.list({ prefix: "b/" })).blobs, rows = [];
      for (const b of list) { const x = await bountyStore.get(b.key, { type: "json" }); if (x?.status === "active") rows.push(x); }
      rows.sort((a,b)=>b.created-a.created);
      return say(rows.length ? "**Active Bounties**\n" + rows.map(x=>`**${x.id}** — ${x.target} — £${x.reward.toLocaleString("en-GB")}\n${x.reason}`).join("\n\n") + `\n\nWebsite: ${site}` : `No active bounties. Website: ${site}`);
    }
    if (d.name === "bounty-remove") {
      if (!admin) return say("Staff only.", true);
      const id = String(o.bounty || "").toUpperCase(), x = await bountyStore.get("b/" + id, {type:"json"});
      if (!x || x.status !== "active") return say("Active bounty not found.", true);
      x.status = "cancelled"; x.closedAt = Date.now(); await bountyStore.setJSON("b/" + id, x); return say(`Bounty **${id}** cancelled.`);
    }
    if (d.name === "bounty-claims") {
      if (!admin) return say("Staff only.", true);
      const list = (await bountyStore.list({prefix:"c/"})).blobs, rows=[];
      for (const b of list) { const x=await bountyStore.get(b.key,{type:"json"}); if(x?.status==="pending") rows.push(x); }
      return say(rows.length ? "**Pending Claims**\n" + rows.map(x=>`**${x.id}** — ${x.gamertag} for bounty ${x.bountyId}\n${x.evidence}`).join("\n\n") + "\nUse `/bounty-review` with claim ID and decision." : "No pending claims.", true);
    }
    if (d.name === "bounty-review") {
      if (!admin) return say("Staff only.", true);
      const id=String(o.claim||"").toUpperCase(), claim=await bountyStore.get("c/"+id,{type:"json"});
      if(!claim||claim.status!=="pending") return say("Pending claim not found.",true);
      try {
        const r = await reviewClaim(bountyStore, st, me, id, o.decision === "approve" ? "approve" : "reject");
        return say(r.decision === "approve" ? `✅ Approved claim **${id}** for bounty ${claim.bountyId}. **${r.money}** was paid into ${claim.gamertag}'s wallet.` : `❌ Rejected claim **${id}**.`);
      } catch (e) { return say(e.message, true) }
    }
    if (d.name === "serverstatus") {
      try {
        const g = await getServerInfo(), up = String(g.status).toLowerCase() === "started";
        return reply({ type: 4, data: { embeds: [{ title: `${up ? "🟢" : "🔴"} ${g.name || "AuthenticZ"}`, color: up ? 0x3dd6a0 : 0xff5d5d, fields: [{ name: "Status", value: up ? "Online" : String(g.status), inline: true }, ...(g.players != null ? [{ name: "Players", value: `${g.players}${g.slots ? " / " + g.slots : ""}`, inline: true }] : [])], footer: { text: site } }] } });
      } catch { return say("I couldn't reach the game server just now. Try again in a minute.", true); }
    }
    if (d.name === "events") {
      const c = await getConfig(getStore("world-event-settings")), gbp = n => "£" + Number(n).toLocaleString("en-GB"), on = f => f ? "" : " _(currently off)_";
      const loot = c.lootTiers.map(t => `• **${t.name}** (\`tier:${t.id}\`) — ${t.enabled && t.price ? gbp(t.price) : "not on sale yet"}\n   ${t.package || t.description}`).join("\n");
      const horde = c.horde.durations.map(m => `${m} min ${gbp(Math.ceil(c.horde.prices[m] * 1 / 20))} per 10 zombies`).join(" · ");
      const gas = c.gas.durations.map(m => `${m} min ${gbp(c.gas.prices[m])}`).join(" · ");
      return reply({ type: 4, data: { embeds: [{ title: "🌍 World Events — buy them with your wallet", color: 0xb35cff,
        description: `**🪂 Loot airdrops**${on(c.enabled.loot)}\n${loot}\n\n**🧟 Zombie horde**${on(c.enabled.horde)} — 10 to ${c.horde.maxZombies} zombies\n${horde}\n\n**☣️ Gas zone**${on(c.enabled.gas)}\n${gas}\n\nBuy with \`/buyevent\`. One of each type per day per gamertag. Orders are reviewed by staff and deployed on the server — you'll be refunded automatically if one can't be run.`.slice(0, 3900), footer: { text: "Wallet: " + site } }] } });
    }
    if (d.name === "buyevent") {
      const body = { type: o.type, tier: o.tier, zombies: o.zombies, duration: o.duration, gamertag: o.gamertag };
      if (o.type === "loot" && !o.tier) return say("Pick a **tier** for a loot airdrop (standard, military or elite).", true);
      if (o.type === "horde" && (!o.zombies || !o.duration)) return say("A zombie horde needs **zombies** (10-200) and a **duration**.", true);
      if (o.type === "gas" && !o.duration) return say("A gas zone needs a **duration**.", true);
      try {
        const order = await placeOrder({ wallet: st, orders: getStore("world-event-orders"), configStore: getStore("world-event-settings"), discordId: me, body });
        return say(`✅ <@${me}> bought ${describeOrder(order)} for **${order.gamertag}**. Order **${order.id}** is with the staff now — if it can't be run you're refunded automatically.`);
      } catch (e) { return say(e.message.includes("Link an Xbox") ? nope : e.message, true); }
    }
    if (d.name === "event-orders") {
      if (!admin) return say("Staff only.", true);
      const all = (await listPrefix(getStore("world-event-orders"), "o/")).sort((a, b) => b.created - a.created), open = ["Pending", "Approved", "Queued", "Deploying"];
      const rows = (o.show === "all" ? all : all.filter(x => open.includes(x.status))).slice(0, 15);
      return say(rows.length ? "**Event orders**\n" + rows.map(x => `\`${x.id}\` **${x.status}** — ${x.gamertag} — ${describeOrder(x)}`).join("\n") + "\nChange one with `/event-status`." : "No event orders waiting. 🎉", true);
    }
    if (d.name === "event-status") {
      if (!admin) return say("Staff only.", true);
      const order = await setOrderStatus({ wallet: st, orders: getStore("world-event-orders"), orderId: String(o.order || "").trim().toUpperCase(), status: o.status, notes: o.notes, by: me }).catch(e => { throw e; });
      return say(`📦 Order **${order.id}** (${order.gamertag}) is now **${order.status}**${order.refundIssued ? " — the player was refunded." : ""}.`);
    }
    if (d.name === "faction-add" || d.name === "faction-remove" || d.name === "faction-members") {
      const fs = getStore("factions"), f = await fs.get("f/" + String(o.faction || ""), { type: "json" });
      if (!f) return say("I couldn't find that faction. Pick one from the list that appears as you type.", true);
      const u = await st.get("u/" + me, { type: "json" }), manager = admin || (u?.gts || []).some(g => same(g, f.leader));
      if (d.name === "faction-members") {
        const rows = [`👑 **${f.leader}** (leader)`, ...(f.members || []).filter(m => !same(m, f.leader)).map(m => `• ${m}`)];
        return say(`🛡️ **${f.name}** — ${rows.length} member${rows.length === 1 ? "" : "s"}\n${rows.join("\n")}${manager && f.discord?.channelName ? `\nPrivate channel: #${f.discord.channelName}` : ""}${manager && f.discord?.unlinked?.length ? `\n⏳ Not linked to Discord yet: ${f.discord.unlinked.join(", ")}` : ""}`, true);
      }
      if (!manager) return say("Only the faction leader or staff can change members.", true);
      const gt = String(o.gamertag || "").trim().replace(/\s+/g, " "), adding = d.name === "faction-add";
      if (!/^[A-Za-z0-9 #_.-]{1,32}$/.test(gt)) return say("That doesn't look like a gamertag.", true);
      f.members = f.members || [];
      if (adding) {
        if (everyoneOf(f).some(m => same(m, gt))) return say(`**${gt}** is already in ${f.name}.`, true);
        if (f.members.length >= 40) return say("A faction can have at most 40 members.", true);
        f.members.push(gt);
      } else {
        if (same(gt, f.leader)) return say("You can't remove the leader. Ask staff to change the leader on the website.", true);
        if (!f.members.some(m => same(m, gt))) return say(`**${gt}** isn't in ${f.name}.`, true);
        f.members = f.members.filter(m => !same(m, gt));
      }
      f.updated = Date.now(); let note = "";
      if (f.discord?.roleId && discordConfigured()) { try { const r = await syncFaction(f); if (summary(r)) note = "\n" + summary(r) + "."; } catch (e) { note = "\n⚠️ Saved, but Discord access could not be updated: " + e.message; } }
      await fs.setJSON("f/" + f.id, f); await refreshFactionPost(f);
      return say(`✅ ${adding ? "Added" : "Removed"} **${gt}** ${adding ? "to" : "from"} **${f.name}**.${note}`, true);
    }
    if (d.name === "traderprices" || d.name === "tradesell") {
      const mode = d.name === "traderprices" ? "buy" : "sell", groups = traderGroups(mode);
      const title = mode === "buy" ? "🛒 Trader — what you can BUY" : "💷 Trader — what the trader PAYS you";
      const embed = (t, desc) => reply({ type: 4, data: { embeds: [{ title: t, description: desc.slice(0, 3900), color: 0xb35cff, footer: { text: `Full list and wallet: ${site}` } }] } });
      const q = String(o.search || "").trim();
      if (q) {
        const hits = searchItems(mode, q);
        if (!hits.length) return say(`No items matching **${q.replace(/[*_`~|>]/g, "")}**. Try a shorter word, or run the command with no search to see the categories.`, true);
        return embed(`${title} — “${q.replace(/[*_`~|>]/g, "")}”`, hits.slice(0, 25).map(h => `${itemLine(h.item)} · ${h.group}`).join("\n") + (hits.length > 25 ? `\n…and ${hits.length - 25} more. Search for something more specific.` : ""));
      }
      if (o.category) {
        const g = groups.find(x => x.label === o.category);
        if (!g) return say("I couldn't find that category.", true);
        let text = "", shown = 0;
        for (const it of g.items) { const line = itemLine(it) + "\n"; if (text.length + line.length > 3700) break; text += line; shown++; }
        return embed(`${title} — ${g.label}`, text + (shown < g.items.length ? `\n…and ${g.items.length - shown} more. Use the **search** option to find a specific item.` : ""));
      }
      return embed(title, groups.map(g => `• **${g.label}** (${g.items.length} items)`).join("\n") + `\n\nRun \`/${d.name}\` again and pick a **category**, or type an item in **search**.`);
    }
    if (d.name === "usernamelink") {
      const gt = String(o.gamertag || "").trim().replace(/\s+/g, " "), who = i.member?.user || i.user;
      let u = await st.get("u/" + me, { type: "json" });
      if (!gt) {
        if (u?.gts?.length) return say(`**${label(u)}** is linked as **${u.gts.join(", ")}**. Balance: **${money(u.balance)}**`);
        return say("You're not linked yet. Type `/usernamelink` and put your Xbox gamertag in the **gamertag** box.", true);
      }
      if (!/^[A-Za-z0-9 #_.-]{1,20}$/.test(gt)) return say("That doesn't look like a gamertag (letters, numbers, spaces, # _ . - only, up to 20 characters).", true);
      if (!u) { await st.setJSON("u/" + me, { id: me, name: who.global_name || who.username, gts: [], typed: [], link: "none", balance: 0, ledger: [], joined: Date.now() }, { onlyIfNew: true }); u = await st.get("u/" + me, { type: "json" }); }
      if ((u.gts || []).some(t => same(t, gt))) return say(`**${gt}** is already linked to you.`, true);
      if ((u.gts || []).length >= RATES.maxAccounts) return say(`You can only link ${RATES.maxAccounts} gamertags. Remove one with /usernameunlink first.`, true);
      const w = await st.setJSON(gtKey(gt), me, { onlyIfNew: true });
      if (w && w.modified === false) return say("That gamertag is already linked to another Discord account. Ask an admin if it's really yours.", true);
      try { await update(st, "u/" + me, x => { x.gts = [...(x.gts || []), gt]; x.typed = [...(x.typed || []), gt]; x.link = "ok" }); }
      catch (e) { await st.delete(gtKey(gt)); return say(e.message, true); }
      try { await syncUserFactions(me); } catch {}
      return say(`✅ <@${me}> linked **${gt}** to their Discord account. They can now use /balance, /pay and the rest.`);
    }
    if (d.name === "usernameunlink") {
      const gt = String(o.gamertag || "").trim();
      try {
        await update(st, "u/" + me, x => { if (!(x.typed || []).some(t => same(t, gt))) throw new Error("I can only remove gamertags you typed in. Xbox ones come from your Discord connections."); x.gts = (x.gts || []).filter(t => !same(t, gt)); x.typed = (x.typed || []).filter(t => !same(t, gt)); });
        if ((await st.get(gtKey(gt), { type: "json" })) === me) await st.delete(gtKey(gt));
        try { await syncUserFactions(me); } catch {}
        return say(`<@${me}> removed **${gt}** from their account.`);
      } catch (e) { return say(e.message, true); }
    }
    if (d.name === "balance") {
      const t = o.user || me;
      if (t !== me && !admin) return say("Only admins can check other players.", true);
      const u = await st.get("u/" + t, { type: "json" });
      if (!u) return say(t === me ? nope : "That player hasn't linked yet.", true);
      return say(`${t === me ? `<@${me}>'s` : label(u) + "'s"} balance: **${money(u.balance)}**`);
    }
    if (d.name === "pay") {
      if (!(await st.get("u/" + me, { type: "json" }))) return say(nope, true);
      if (!(await st.get("u/" + o.user, { type: "json" }))) return say("That player hasn't linked yet on the website.", true);
      await transfer(st, me, o.user, o.amount);
      return say(`<@${me}> paid <@${o.user}> **${money(o.amount)}**`);
    }
    if (d.name === "top") {
      const t = (await everyone(st)).filter(x => x.gts?.length && x.balance > 0).sort((a, b) => b.balance - a.balance).slice(0, 10);
      return say(t.length ? "**Richest players**\n" + t.map((x, n) => `${n + 1}. ${label(x)} - ${money(x.balance)}`).join("\n") : "Nobody has any money yet.");
    }
    if (d.name === "take" || d.name === "give") {
      if (!admin) return say("Admins only.", true);
      const take = d.name === "take", a = Math.abs(Math.trunc(o.amount)), why = o.item ? o.item.slice(0, 50) : "";
      const u = await adjust(st, o.user, take ? -a : a, why && (take ? "Purchase: " : "Credit: ") + why);
      return say(`${take ? "Charged" : "Gave"} <@${o.user}> **${money(a)}**${why ? ` (${why})` : ""}. New balance: ${money(u.balance)}`);
    }
  } catch (e) { return say(e.message, true) }
  return say("Unknown command", true);
};
export const config = { path: "/api/discord" };
