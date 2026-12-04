---- MODULE SharedRecord ----
EXTENDS Naturals
CONSTANTS Staff, VersionCheck
VARIABLES version, pc, seen, lost
vars == <<version, pc, seen, lost>>

Init == /\ version = 0
        /\ pc = [s \in Staff |-> "idle"]
        /\ seen = [s \in Staff |-> 0]
        /\ lost = FALSE

Open(s) == /\ pc[s] = "idle"
           /\ pc' = [pc EXCEPT ![s] = "editing"]
           /\ seen' = [seen EXCEPT ![s] = version]
           /\ UNCHANGED <<version, lost>>

Save(s) == /\ pc[s] = "editing"
           /\ ~(VersionCheck /\ seen[s] # version)
           /\ version' = version + 1
           /\ lost' = (lost \/ seen[s] # version)
           /\ pc' = [pc EXCEPT ![s] = "done"]
           /\ UNCHANGED seen

Reject(s) == /\ pc[s] = "editing"
             /\ VersionCheck
             /\ seen[s] # version
             /\ pc' = [pc EXCEPT ![s] = "rejected"]
             /\ UNCHANGED <<version, seen, lost>>

Retry(s) == /\ pc[s] = "rejected"
            /\ pc' = [pc EXCEPT ![s] = "idle"]
            /\ UNCHANGED <<version, seen, lost>>

AllDone == /\ \A s \in Staff : pc[s] = "done"
           /\ UNCHANGED vars

Next == \/ \E s \in Staff : Open(s) \/ Save(s) \/ Reject(s) \/ Retry(s)
        \/ AllDone

Spec == Init /\ [][Next]_vars

NoLostUpdate == ~lost
====
