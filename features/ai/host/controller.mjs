import { runUtilityTool, utilityTools } from './utility-tools.mjs';
import { randomUUID } from 'node:crypto';
import { allowedTools, validateChat, validateTool, MAX_MESSAGE_BYTES, MAX_OUTPUT_BYTES, messageWithinLimit } from './protocol.mjs';
import { JsonLineProcess } from './cli.mjs';
import { generateOpenAiImage } from './image-generation.mjs';

// Only these parser messages synchronously emit ordinary text. In particular,
// terminal/result messages must flush before the provider resolves its promise.
const textDelta = (message) => message?.method === 'item/agentMessage/delta' ||
  message?.type === 'stream_event' && message.event?.type === 'content_block_delta' && message.event.delta?.type === 'input_json_delta';

export class HostController {
  #discovery;
  #discovering = false;
  #active;
  #pending = new Map();
  constructor(providers, send, { toolTimeout = 60_000, integrationTool, prepareChat, generateImage = generateOpenAiImage } = {}) {
    this.providers = providers; this.send = send; this.toolTimeout = toolTimeout; this.integrationTool = integrationTool; this.prepareChat = prepareChat; this.generateImage = generateImage;
  }
  async discover(refresh = false) {
    if (refresh && !this.#active && !this.#discovering) this.#discovery = undefined;
    if (!this.#discovery) {
      this.#discovering = true;
      this.#discovery = Promise.all(this.providers.map((provider) => provider.discover())).finally(() => { this.#discovering = false; });
    }
    return this.#discovery;
  }
  async receive(message) {
    try {
      if (!message || typeof message !== 'object' || Array.isArray(message)) throw new Error('Invalid native message.');
      if (message.type === 'init') {
        this.send({ type: 'status', ...(typeof message.id === 'string' ? { id: message.id } : {}), providers: await this.discover(true) }); return;
      }
      if (message.type === 'cancel') {
        if (this.#active?.id === message.id) this.cancel();
        return;
      }
      if (message.type === 'toolResult') { this.toolResult(message); return; }
      validateChat(message);
      if (this.#active) throw new Error('Another chat is already running. Stop it before starting a new request.');
      const run = { id: message.id, controller: new AbortController(), tools: [], chunks: [], bytes: 0 };
      run.flush = (next) => {
        if (textDelta(next)) return;
        run.turn?.flushers.delete(run.flush);
        run.turn = undefined;
        if (!run.chunks.length) return;
        const text = run.chunks.join('');
        run.chunks = []; run.bytes = 0;
        this.send({ type: 'delta', text, id: run.id });
      };
      this.#active = run;
      try {
        if (message.recallOS !== undefined) {
          try {
            const { reviewedRecallOSProfile } = await import('./recallos.mjs');
            message = { ...message, recallOS: await reviewedRecallOSProfile(message.recallOS) };
          } catch (error) {
            if (!run.controller.signal.aborted) this.send({ type: 'error', id: run.id, source: 'recallos', error: error.message });
            return;
          }
          if (run.controller.signal.aborted) return;
        }
        if (message.browserTask === 'image') {
          const generatedImage = await this.generateImage(message.message, run.controller.signal);
          if (this.#active === run) this.send({ type: 'complete', id: run.id, generatedImage });
          return;
        }
        const useOrganato = !message.recallOS && !message.browserTask && !message.researchSources && message.context?.kind !== 'pdf-view' && this.prepareChat;
        message = { ...message, organato: useOrganato ? await this.prepareChat() : false };
        if (run.controller.signal.aborted) return;
        run.tools = allowedTools(message);
        await this.discover();
        if (run.controller.signal.aborted) return;
        const provider = this.providers.find((entry) => entry.id === message.provider);
        await provider.chat(message, {
          signal: run.controller.signal,
          emit: (event) => this.#emit(run, event),
          callTool: (name, args) => this.callTool(run, name, args),
        });
        run.flush();
        if (this.#active === run) this.send({ type: 'complete', id: run.id });
      } catch (error) {
        run.flush();
        if (this.#active === run && !run.controller.signal.aborted) this.send({ type: 'error', id: run.id, error: error.message.slice(0, 1500), ...(message.browserTask === 'image' ? { source: 'image' } : {}) });
      } finally {
        run.turn?.flushers.delete(run.flush);
        run.turn = undefined;
        run.chunks = [];
        if (this.#active === run) this.#active = undefined;
        this.rejectTools(run.id, new Error('Chat ended.'));
      }
    } catch (error) { this.send({ type: 'error', ...(typeof message?.id === 'string' ? { id: message.id.slice(0, 100) } : {}), error: error.message.slice(0, 1500) }); }
  }
  #emit(run, event) {
    if (this.#active !== run || run.controller.signal.aborted) return;
    const turn = JsonLineProcess.outputTurn;
    if (!turn || !textDelta(turn.message) || event?.type !== 'delta' || typeof event.text !== 'string' || Object.keys(event).length !== 2 || !Object.hasOwn(event, 'type') || !Object.hasOwn(event, 'text')) {
      run.flush();
      if (this.#active === run && !run.controller.signal.aborted) this.send({ ...event, id: run.id });
      return;
    }
    // Count escaped UTF-8 bytes per fragment, never reserialize a growing batch.
    // Split surrogate pairs may overestimate by 8 bytes, causing an earlier flush.
    const bytes = Buffer.byteLength(JSON.stringify(event.text)) - 2;
    run.overhead ??= Buffer.byteLength(JSON.stringify({ type: 'delta', text: '', id: run.id }));
    if (run.bytes + bytes + run.overhead > MAX_OUTPUT_BYTES || run.chunks.length >= 256) run.flush();
    if (this.#active !== run || run.controller.signal.aborted) return;
    if (bytes + run.overhead > MAX_OUTPUT_BYTES) { this.send({ ...event, id: run.id }); return; }
    run.turn = turn;
    run.chunks.push(event.text); run.bytes += bytes;
    turn.flushers.add(run.flush);
  }
  async callTool(run, name, args) {
    run.flush();
    if (this.#active !== run || run.controller.signal.aborted) throw new Error('Cancelled.');
    validateTool(name, args, run.tools);
    if (utilityTools.some(tool => tool.name === name)) return runUtilityTool(name, args);
    // Do not let untrusted search snippets trigger account actions, or
    // allow private account results to become search input in the same turn.
    const scope = name.startsWith('organato_') ? 'account' : name.endsWith('_search') ? 'search' : null;
    if (scope && run.scope && scope !== run.scope) throw new Error('Keep public search and account actions in separate messages.');
    if (scope) run.scope = scope;
    if (name.startsWith('organato_')) {
      if (!this.integrationTool) throw new Error('Organato is unavailable.');
      return this.integrationTool(name, args, run.controller.signal);
    }
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.#pending.delete(requestId); reject(new Error('The browser action timed out.')); }, this.toolTimeout);
      this.#pending.set(requestId, { id: run.id, resolve, reject, timer });
      this.send({ type: 'tool', id: run.id, requestId, name, args });
    });
  }
  toolResult(message) {
    const pending = this.#pending.get(message.requestId);
    if (!pending || pending.id !== message.id || this.#active?.id !== message.id) return;
    this.#pending.delete(message.requestId); clearTimeout(pending.timer);
    try {
      if (!messageWithinLimit(message, MAX_MESSAGE_BYTES - 1000)) throw new Error('Browser action result is too large.');
      if (typeof message.error === 'string') throw new Error(message.error.slice(0, 1000));
      if (!message.result || typeof message.result !== 'object' || Array.isArray(message.result)) throw new Error('Invalid browser action result.');
      pending.resolve(message.result);
    } catch (error) { pending.reject(error); }
  }
  rejectTools(id, error) {
    for (const [key, pending] of this.#pending) {
      if (pending.id !== id) continue;
      clearTimeout(pending.timer); pending.reject(error); this.#pending.delete(key);
    }
  }
  cancel() {
    const run = this.#active;
    if (!run) return;
    this.#active = undefined;
    try { run.flush(); }
    finally {
      run.controller.abort();
      this.rejectTools(run.id, new Error('Cancelled.'));
    }
    this.send({ type: 'complete', id: run.id, cancelled: true });
  }
  close() { this.cancel(); }
}
