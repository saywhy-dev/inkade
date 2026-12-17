import type React from "react";
import type { TextInput } from "react-native";

/** Ref handle for the capture composer content field backed by `MobileInput`. */
export type CaptureContentInputRef = React.RefObject<
  React.ComponentRef<typeof TextInput> | null
>;
