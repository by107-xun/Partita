import { WebSocket } from "ws";
import {
  deleteRecording, findFfmpeg, listRecordings, onRecordingsChanged, readTranscript, retryRecording, setFfmpegPath,
} from "../recordings";
import { asrFixes, saveAsrFixes } from "../asr";
import { broadcast, type ClientMsg, send } from "./hub";

const view = () => ({ type: "recording_list" as const, payload: { recordings: listRecordings(), ffmpeg: findFfmpeg() } });

export function wireRecordingBroadcast(): void { onRecordingsChanged(() => broadcast(view())); }

export async function onGetRecordings(socket: WebSocket, _msg: ClientMsg<"get_recordings">) {
  send(socket, view());
}

export async function onGetRecordingTranscript(socket: WebSocket, msg: ClientMsg<"get_recording_transcript">) {
  send(socket, { type: "recording_transcript", payload: readTranscript(String(msg.payload?.id ?? "")) });
}

export async function onDeleteRecording(_socket: WebSocket, msg: ClientMsg<"delete_recording">) {
  deleteRecording(String(msg.payload?.id ?? ""));
}

export async function onRetryRecording(_socket: WebSocket, msg: ClientMsg<"retry_recording">) {
  retryRecording(String(msg.payload?.id ?? ""));
}

export async function onSetRecordingFfmpeg(socket: WebSocket, msg: ClientMsg<"set_recording_ffmpeg">) {
  if (!setFfmpegPath(String(msg.payload?.path ?? ""))) {
    send(socket, { type: "system", payload: { text: "这个位置不对：要指到一个叫 ffmpeg.exe、而且真存在的文件" } });
  }
  send(socket, view());
}

const fixesMsg = () => ({ type: "asr_fixes" as const, payload: { fixes: asrFixes() } });
export async function onGetAsrFixes(socket: WebSocket, _msg: ClientMsg<"get_asr_fixes">) {
  send(socket, fixesMsg());
}
export async function onSetAsrFixes(_socket: WebSocket, msg: ClientMsg<"set_asr_fixes">) {
  saveAsrFixes(msg.payload?.fixes);
  broadcast(fixesMsg());
}
