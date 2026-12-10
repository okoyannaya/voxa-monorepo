import { useState, type FormEvent } from "react";

import type { ParticipantCapacity } from "@voxa/contracts/room";

const capacities: ParticipantCapacity[] = [2, 3, 4];

export function HomeRoute() {
  const [displayName, setDisplayName] = useState("");
  const [requestedCapacity, setRequestedCapacity] =
    useState<ParticipantCapacity>(2);
  const [creationRequested, setCreationRequested] = useState(false);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreationRequested(true);
  }

  return (
    <main>
      <header>
        <p>Voxa</p>
        <h1>Start a session</h1>
        <p>Join without registration.</p>
      </header>

      <form onSubmit={handleSubmit}>
        <label>
          Display name
          <input
            autoComplete="name"
            maxLength={64}
            name="displayName"
            onChange={(event) => setDisplayName(event.target.value)}
            required
            value={displayName}
          />
        </label>

        <label>
          Requested room capacity
          <select
            name="capacity"
            onChange={(event) =>
              setRequestedCapacity(Number(event.target.value) as ParticipantCapacity)
            }
            value={requestedCapacity}
          >
            {capacities.map((capacity) => (
              <option key={capacity} value={capacity}>
                {capacity} participants
              </option>
            ))}
          </select>
        </label>

        <button type="submit">Start a session</button>
      </form>

      <p>
        The backend creates the room ID and remains authoritative for capacity
        and participant permissions.
      </p>

      {creationRequested ? (
        <p role="status">
          Room creation will be connected to the backend in the next frontend
          task.
        </p>
      ) : null}
    </main>
  );
}
