# Agents

The owner's agents service: agents that run on their own or on request, and the web app where the owner starts work, answers agents and watches the fleet.

## Work

**Run**:
One session of one agent, from its start to its end.
_Avoid_: Job, task, execution

**Thread**:
A first **Run** and every follow-up and retry of it, read as one conversation.
_Avoid_: Chain, conversation, session

**Needs you**:
The state of a **Thread** whose newest **Run** waits for the owner, failed and the owner has not seen it since, or has an open **Handoff offer**.
_Avoid_: Waiting for you, attention, inbox

**Ticket question**:
A question that a ticket in an approved ticket list asks the owner before the work can go on. It is not a **Thread**, so it never shows in the **Threads view**.
_Avoid_: Ticket prompt, blocker

**Handoff offer**:
An agent's offer to pass a **Thread** on to another agent, which the owner takes or refuses.
_Avoid_: Handover

## The app

**Threads view**:
The sidebar view of the work: the **New thread page** row, then each **Thread** that **Needs you**, then every other **Thread**, each tagged with its agent.
_Avoid_: Chat view, inbox

**Agent tag**:
The colored label under a **Thread** title that names the agent that started it. The color comes from the agent file, or from a hash of the agent id when the file sets none.
_Avoid_: Badge, chip, label

**Dashboard view**:
The sidebar view of the whole fleet: the **Overview** and the other screens, and the agents.
_Avoid_: Admin, home

**Overview**:
The first screen of the **Dashboard view**: a short, curated picture of the fleet.
_Avoid_: Home, dashboard

**New thread page**:
The page where the owner starts a new **Thread**. The app opens on it.
_Avoid_: Home, start dialog, composer

**Swap row**:
The row at the foot of the sidebar that moves between the **Threads view** and the **Dashboard view**.
_Avoid_: Toggle, switcher
