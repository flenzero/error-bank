import type { Metadata } from "next";
import { ErrorBankApp } from "./components/ErrorBankApp";
import { PasscodeGate } from "./components/PasscodeGate";

export const metadata: Metadata = {
  title: "小群错题",
  description: "内部使用的移动端错题库。",
};

export default function Home() {
  return (
    <PasscodeGate>
      <ErrorBankApp />
    </PasscodeGate>
  );
}
