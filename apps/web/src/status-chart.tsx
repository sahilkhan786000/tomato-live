import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { Operations } from "./api";
import { title } from "./ui";
export default function StatusChart({
  statuses,
}: {
  statuses: Operations["statuses"];
}) {
  return (
    <ResponsiveContainer width="100%" height={230}>
      <BarChart
        data={statuses.map((row) => ({ ...row, label: title(row.status) }))}
        layout="vertical"
        margin={{ left: 8, right: 16 }}
      >
        <CartesianGrid strokeDasharray="3 3" horizontal={false} />
        <XAxis
          type="number"
          allowDecimals={false}
          fontSize={11}
          tickLine={false}
        />
        <YAxis
          type="category"
          dataKey="label"
          width={81}
          fontSize={11}
          tickLine={false}
          axisLine={false}
        />
        <Tooltip cursor={{ fill: "#f9efea" }} />
        <Bar
          dataKey="count"
          name="Orders"
          fill="#c73629"
          radius={[0, 4, 4, 0]}
          barSize={14}
        />
      </BarChart>
    </ResponsiveContainer>
  );
}
