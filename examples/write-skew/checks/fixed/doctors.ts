import { db } from "../../model/db";
import { goOffCallLocked } from "../../src/on-call";
import { doctors } from "../../src/schema";

export const leave = async (doctorId: 1 | 2) => goOffCallLocked(doctorId);

export const someoneIsOnCall = () => db.committed(doctors).some((doctor) => doctor.isOnCall);
