import type { useInkadeTranslation } from "@inkade/i18n";
import type { useNavigate } from "@tanstack/react-router";

export type CommandTranslateFn = ReturnType<typeof useInkadeTranslation>["t"];
export type CommandNavigateFn = ReturnType<typeof useNavigate>;
