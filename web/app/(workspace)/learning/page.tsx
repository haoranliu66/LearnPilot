import { LayoutLearningHome } from "@/features/ui-layout/slots"

import StudentWorkspace from "@/components/learnpilot/StudentWorkspace"

export default function LearningPage() {
  if (process.env.LEARNPILOT_ENABLED === "1") return <StudentWorkspace />
  return <LayoutLearningHome />
}
