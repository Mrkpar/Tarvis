# Tarvis

A personal AI coding and computer assistant.

## Overview

Tarvis is an autonomous personal AI coding and computer assistant designed to assist with coding tasks, provide insights, and automate workflows. It leverages advanced AI and automation to enhance productivity and efficiency.

## Purpose

The purpose of Tarvis is to act as a personal assistant for developers, helping with tasks such as code generation, debugging, and automation. It is built to integrate seamlessly with existing development workflows.

## Architecture

Tarvis is built using the following technologies and tools:
- Node.js
- JavaScript
- PowerShell
- JSON

## Components

- **Agent**: The core component that handles tasks and interacts with the user.
- **Command Interpreter**: Parses and executes commands.
- **AI Assistant**: Provides AI-driven insights and assistance.

## Tools and Capabilities

- Code generation and modification
- Debugging assistance
- Automation of repetitive tasks
- Integration with development tools and environments

## How the Agent Works

The agent is responsible for interpreting user commands, executing tasks, and providing feedback. It uses a combination of predefined rules and AI-driven logic to accomplish its tasks.

## How to Run Tarvis

1. Clone the repository.
2. Install the required dependencies using `npm install`.
3. Run the agent using `node agent/agent.js`.

## Verification

After running Tarvis, ensure that it is functioning as expected by testing its capabilities and verifying its output.

## Autonomous coding worker

Tarvis can run coding tasks against an approved workspace without requiring source files to be pasted into chat.

The always-on Tarvis server can delegate filesystem, Git, test, build, and command operations to `worker/codingWorker.js` on the development machine.

Configure:

- `TARVIS_CODING_WORKER_URL`
- `TARVIS_CODING_WORKER_TOKEN`
- `TARVIS_WORKSPACE_ROOTS`

The worker enforces the approved workspace roots and requires the bearer token when one is configured.

Long-running tasks are persisted under `data/agent-tasks/` and can be resumed through the agent task API.


## George — multi-phone arrival automation

George is the reusable geofence engine behind Tarvis's HAL gate arrival automation. The Tarvis dashboard configures one home boundary and three independently adjustable approach zones on an OpenStreetMap/Leaflet map. Authorised Android devices register through TarvisPhone, arm on departure, and submit a single arrival event when they enter a configured approach zone.

The server validates device ownership, monitoring state, GPS accuracy, the configured zone and the physical gate state. A tenant-scoped Firestore transaction coalesces simultaneous phone arrivals and creates at most one HAL command. The Tarvis actuator adapter translates the approved decision into the existing commands collection contract.

- Backend module: server/george/
- Dashboard: public/george.js and public/george.css
- Android adapter: Mrkpar/TarvisPhone
- Product architecture and future agent-skill contract: docs/george/ARCHITECTURE.md
- Tenant identifier: GEORGE_TENANT_ID (defaults to "default")

George is opt-in and disabled until the owner saves all four map points. Do not deploy automatic gate actuation until the phone build has been tested and the gate-state behaviour has been verified on-site.
