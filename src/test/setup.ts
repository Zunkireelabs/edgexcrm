import { configure } from "@testing-library/react";

// Loaded CI runners can take >1s (the default) to draw a screen; waits are condition-based, so this only costs time when slow.
configure({ asyncUtilTimeout: 10000 });
