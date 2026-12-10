import { createBrowserRouter } from "react-router-dom";

import { HomeRoute } from "./routes/home.js";
import { RoomRoute } from "./routes/room.js";

export const router = createBrowserRouter([
  {
    path: "/",
    element: <HomeRoute />,
  },
  {
    path: "/room/:roomId",
    element: <RoomRoute />,
  },
]);
