import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@ctrl-ui/react/ui/tooltip";

/** Control UI does not re-export Base UI's handle factory; Inkade keeps the name stable. */
export const TooltipCreateHandle: typeof TooltipPrimitive.createHandle =
  TooltipPrimitive.createHandle;

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger };
