const toggle = document.getElementById("toggle");
const log = document.getElementById("log");

let ws, audioCtx, worklet, stream;
let playhead = 0;
let running = false;

function append(role, text) {
  const div = document.createElement("div");
  div.className = role;
  div.textContent = `${role}: ${text}`;
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
}

async function start() {
  const tokenRes = await fetch("/api/voice-token");
  if (!tokenRes.ok) throw new Error(`token endpoint ${tokenRes.status}`);
  const { token } = await tokenRes.json();

  audioCtx = new AudioContext({ sampleRate: 24000 });
  await audioCtx.audioWorklet.addModule("/pcm-processor.js");

  const wsUrl = new URL("wss://agents.assemblyai.com/v1/ws");
  wsUrl.searchParams.set("token", token);
  ws = new WebSocket(wsUrl);

  ws.addEventListener("open", () => {
    append("system", "connected");
    ws.send(
      JSON.stringify({
        type: "session.update",
        session: {
          system_prompt:
            "You are a helpful voice assistant. Keep responses brief and conversational.",
          greeting: "Hi there! How can I help you today?",
          output: { voice: "ivy" },
        },
      })
    );
  });

  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.type === "reply.audio") {
      playAudio(msg.data);
    } else if (msg.type === "transcript.user" && msg.text) {
      append("user", msg.text);
    } else if (msg.type === "transcript.agent" && msg.text) {
      append("agent", msg.text);
    }
  });

  ws.addEventListener("close", () => append("system", "connection closed"));
  ws.addEventListener("error", () => append("system", "connection error"));

  stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, sampleRate: 24000 },
  });
  const source = audioCtx.createMediaStreamSource(stream);
  worklet = new AudioWorkletNode(audioCtx, "pcm-processor");
  worklet.port.onmessage = (e) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const bytes = new Uint8Array(e.data);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    ws.send(JSON.stringify({ type: "input.audio", audio: btoa(bin) }));
  };
  source.connect(worklet);
  playhead = audioCtx.currentTime;
}

function playAudio(b64) {
  const raw = atob(b64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const view = new DataView(bytes.buffer);
  const sampleCount = bytes.length / 2;
  const buf = audioCtx.createBuffer(1, sampleCount, 24000);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < sampleCount; i++) {
    ch[i] = view.getInt16(i * 2, true) / 32768;
  }

  const src = audioCtx.createBufferSource();
  src.buffer = buf;
  src.connect(audioCtx.destination);
  const startAt = Math.max(playhead, audioCtx.currentTime);
  src.start(startAt);
  playhead = startAt + buf.duration;
}

async function stop() {
  if (ws && ws.readyState === WebSocket.OPEN) ws.close();
  if (stream) stream.getTracks().forEach((t) => t.stop());
  if (audioCtx) await audioCtx.close();
  ws = audioCtx = worklet = stream = null;
}

toggle.addEventListener("click", async () => {
  toggle.disabled = true;
  try {
    if (running) {
      await stop();
      running = false;
      toggle.textContent = "Start";
    } else {
      await start();
      running = true;
      toggle.textContent = "Stop";
    }
  } catch (err) {
    append("system", "error: " + err.message);
  } finally {
    toggle.disabled = false;
  }
});
