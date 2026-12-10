import { Link, useParams } from "react-router-dom";

import type { RoomCloseReason, RoomSnapshot } from "@voxa/contracts/room";

type RoomPhase = "checking" | "pre_join" | "connected" | "terminal";

type RoomTerminalState =
  | { kind: "room_ended"; reason: RoomCloseReason }
  | { kind: "state_lost" }
  | { kind: "reconnect_expired" }
  | { kind: "sfu_unavailable" };

interface RoomStateBoundary {
  phase: RoomPhase;
  snapshot: RoomSnapshot | null;
  terminal: RoomTerminalState | null;
}

const initialRoomState: RoomStateBoundary = {
  phase: "checking",
  snapshot: null,
  terminal: null,
};

export function RoomRoute() {
  const { roomId = "" } = useParams<{ roomId: string }>();
  const state = initialRoomState;

  if (state.terminal) {
    return <RoomEndedScreen roomId={roomId} terminal={state.terminal} />;
  }

  return (
    <main>
      <header>
        <p>Voxa room</p>
        <h1>Room {roomId}</h1>
      </header>

      <section aria-live="polite">
        <h2>{state.phase === "checking" ? "Checking the room" : "Pre-join"}</h2>
        <p>
          Room availability, role, capacity and participant state will be
          rendered only after a server response and WSS bootstrap.
        </p>
      </section>

      <Link to="/">Back to start</Link>
    </main>
  );
}

function RoomEndedScreen({
  roomId,
  terminal,
}: {
  roomId: string;
  terminal: RoomTerminalState;
}) {
  const message =
    terminal.kind === "room_ended"
      ? `Room ${roomId} ended: ${terminal.reason}.`
      : terminal.kind === "state_lost"
        ? "The room state is no longer available."
        : terminal.kind === "reconnect_expired"
          ? "The reconnect window has expired."
          : "The media provider is temporarily unavailable.";

  return (
    <main>
      <h1>Room unavailable</h1>
      <p>{message}</p>
      <Link to="/">Create a new room</Link>
    </main>
  );
}
