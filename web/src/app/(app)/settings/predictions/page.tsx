import { ApiErrorState } from "@/components/ApiErrorState";
import { api, getMe, type Me, type PredictionModelsT } from "@/lib/api";
import { isAdmin } from "@/lib/roles";

import { PredictionsManager } from "./PredictionsManager";

export const metadata = { title: "Predictions" };

export default async function PredictionsPage() {
  let me: Me;
  let data: PredictionModelsT;
  try {
    [me, data] = await Promise.all([getMe(), api.predictionModels()]);
  } catch (e) {
    return <ApiErrorState error={e} />;
  }
  return <PredictionsManager data={data} canAdmin={isAdmin(me.role)} />;
}
