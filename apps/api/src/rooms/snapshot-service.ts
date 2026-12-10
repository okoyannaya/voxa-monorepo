import type { RoomId } from "@voxa/contracts/ids";
import type { RoomSnapshot } from "@voxa/contracts/room";
import type { RoomStore } from "./store.js";

/** Reads the room view inside RoomStore's per-room serialization boundary. */
export class SnapshotService {
  constructor(private readonly rooms: RoomStore) {}

  read(roomId: RoomId): Promise<RoomSnapshot> {
    return this.rooms.readSnapshot(roomId);
  }
}
